const current = "2026-06-13",
  previous = "2026-06-06";
const observed = ["2025-04-01", previous, current];

export async function loadConversation(page, origin) {
  // Synthetic coordinates, totals and classifications. No live data or external tiles.
  const sites = Array.from({ length: 27 }, (_, i) => ({
    locationId: String(i + 1).padStart(2, "0"),
    displayName: "Synthetic " + (i + 1),
    latitude: 36.69 + i * 0.0004,
    longitude: 137.21 + (i % 4) * 0.001,
    areaId: i < 13 ? "1" : "2",
    supportsAttributes: true,
  }));
  const venue = { ...sites[16], locationId: "event", displayName: "Synthetic venue" };
  const events = [
    {
      eventId: "demo",
      eventName: "合成スゴ技",
      venueLocationId: "event",
      sessions: [{ dateJst: current, startTimeJst: "10:30:00", endTimeJst: "16:00:00" }],
    },
  ];
  await page.route("**/*", async (route) => {
    const { origin: host, pathname, searchParams } = new URL(route.request().url());
    if (host !== origin) return route.abort();
    if (pathname === "/" || pathname.startsWith("/assets/") ||
        (pathname === "/conversation" && route.request().method() === "POST")) return route.continue();
    const from = searchParams.get("dateFrom"), to = searchParams.get("dateTo") ?? from;
    const dates = observed.filter((day) => day >= from && day <= to);
    const place = searchParams.get("locationId");
    const reads = dates.flatMap((date) => sites.filter((site) => !place || site.locationId === place).flatMap((site) =>
      [11, 12, 13, 14].map((hour) => {
        const age = site.locationId === "09" ? [3, 5, 12, 8][hour - 11] : 6;
        return {
          observedDateJst: date,
          hourJst: hour,
          locationId: site.locationId,
          qualityFlag: "ok",
          passingCount: date === "2025-04-01" ? 77 : date === previous ? 100 : hour === 13
            ? { "01": 150, "02": 130 }[site.locationId] ?? 120
            : 120,
          age30Count: age,
          age0Count: 0,
          age10Count: 0,
          age20Count: 0,
          age40Count: 0,
          age50Count: 0,
          age60Count: 0,
          age70PlusCount: 0,
          maleCount: 10,
          femaleCount: 5,
        };
      }),
    ));
    if (pathname === "/forecast") {
      const days = [current, "2026-06-14"].map(day => ({
        day, primary: "chronos_small", publishedAs: "chronos_small",
        models: [{ id: "latest", label: "Synthetic forecast", issuedAt: "2026-06-12T17:00:00+09:00" }],
        sites: sites.map(({ locationId }) => ({ locationId, predictions: { latest: Array(24).fill(233.86) } })),
      }));
      return route.fulfill({ json: { days } });
    }
    const items =
      {
        "/pedestrian-dates": observed.map(observedDateJst => ({ observedDateJst, validLocationCount: 27 })),
        "/events": events,
        "/location-context": sites.map(({ locationId }) => ({
          locationId, radiusM: Number(searchParams.get("radiusM")), populationSeries: [], mesh: null,
          urban: { poiTotalCount: Number(searchParams.get("radiusM")), poiFoodDrinkCount: 40, poiRetailCount: 60,
            poiPublicCultureCount: 20, roadPedestrianRatio: 0.2, roadTotalLengthM: 1400, overtureRelease: "合成" },
        })),
        "/locations": { camera: sites, event_venue: [venue], tram_stop: [] }[searchParams.get("locationType")],
        "/pedestrian-counts": reads,
      }[pathname] ?? [];
    return route.fulfill({
      json: {
        items, dataClassification: "synthetic_fixture",
        provenance: [{ sourceName: "合成データ", datasetVersion: "fixture-1" }],
      },
      headers: { "x-snapshot-version": "test" },
    });
  });
  await page.goto(origin + "/?copilot=chat&basemap=offline-grid&motion=reduce");
}
