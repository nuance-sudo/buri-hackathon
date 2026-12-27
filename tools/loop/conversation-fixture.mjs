const current = "2026-06-13",
  previous = "2026-06-06";
const observed = ["2025-04-01", previous, current];

export function fixtureResponses({ extraDates = [], usual = false, fullDay = false, adjustCount, siteNames, forecastValue } = {}) {
  // Synthetic coordinates, totals and classifications. No live data or external tiles.
  const sites = Array.from({ length: 27 }, (_, i) => ({
    locationType: "camera",
    locationId: String(i + 1).padStart(2, "0"),
    displayName: siteNames?.[String(i + 1).padStart(2, "0")] ?? "Synthetic " + (i + 1),
    latitude: 36.69 + i * 0.0004,
    longitude: 137.21 + (i % 4) * 0.001,
    areaId: i < 13 ? "1" : "2",
    supportsAttributes: true,
  }));
  // Hourly counts for a five-hour Saturday comparison, including a legitimate zero.
  const fifties = {
    "2026-05-16": [0, 10, 10, 10, 10],
    "2026-05-23": [10, 10, 10, 10, 10],
    "2026-05-30": [12, 12, 12, 12, 12],
    [previous]: [14, 14, 14, 14, 15],
    [current]: [16, 16, 16, 16, 16],
  };
  const available = fullDay ? [...observed, ...extraDates, "2026-06-08", "2026-06-09", "2026-06-10", "2026-06-11", "2026-06-12"] : observed;
  const hours = fullDay ? Array.from({ length: 19 }, (_, i) => i + 5) : [11, 12, 13, 14];
  const venue = { ...sites[16], locationId: "event", locationType: "event_venue", displayName: "Synthetic venue" };
  const events = [
    {
      eventId: "demo",
      eventName: "合成スゴ技",
      venueLocationId: "event",
      sessions: [{ dateJst: current, startTimeJst: "10:30:00", endTimeJst: "16:00:00" }],
    },
  ];
  function responseFor(pathname, searchParams = new URLSearchParams()) {
    if (pathname === "/map-bootstrap") {
      const period = new URLSearchParams({ dateFrom: current, dateTo: current });
      return {
        date: current, locations: responseFor("/locations"), dates: responseFor("/pedestrian-dates"),
        network: responseFor("/transit-network"), forecast: responseFor("/forecast"),
        counts: responseFor("/pedestrian-counts", period), weather: responseFor("/weather-hourly", period),
        departures: responseFor("/transit-stop-hourly", new URLSearchParams({ date: current })),
      };
    }
    const adjusted = items => pathname === "/pedestrian-counts" && adjustCount ? items.map(adjustCount) : items;
    if (usual && (pathname === "/pedestrian-dates" || pathname === "/pedestrian-counts")) {
      const date = searchParams.get("dateFrom");
      const items = pathname === "/pedestrian-dates"
        ? Object.keys(fifties).map(observedDateJst => ({ observedDateJst, validLocationCount: 1 }))
        : fifties[date].map((age50Count, index) => ({
          observedDateJst: date, hourJst: 11 + index, locationId: "17", qualityFlag: "ok", passingCount: 120,
          age0Count: 0, age10Count: 0, age20Count: 0, age30Count: 6, age40Count: 0, age50Count,
          age60Count: 0, age70PlusCount: 0, maleCount: 10, femaleCount: 5,
        }));
      return { items: adjusted(items), dataClassification: "synthetic_fixture" };
    }
    const from = searchParams.get("dateFrom"), to = searchParams.get("dateTo") ?? from;
    const dates = available.filter((day) => day >= from && day <= to);
    const place = searchParams.get("locationId");
    const reads = dates.flatMap((date) => sites.filter((site) => !place || site.locationId === place).flatMap((site) =>
      hours.map((hour) => {
        const age = site.locationId === "09" ? [3, 5, 12, 8][hour - 11] ?? 6 : 6;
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
        sites: sites.map(({ locationId }) => ({ locationId, predictions: { latest: Array.from({ length: 24 }, (_, hour) => forecastValue?.(day, locationId, hour) ?? 233.86) } })),
      }));
      return { days };
    }
    const items =
      {
        "/pedestrian-dates": available.map(observedDateJst => ({ observedDateJst, validLocationCount: 27 })),
        "/events": events,
        "/weather-hourly": extraDates.length ? dates.map(observedDateJst=>({observedDateJst, hourJst:12, metricKey:"weather_label", isPrimarySource:true, qualityFlag:"normal", rawValue:"晴"})) : [],
        "/location-context": sites.map(({ locationId }) => ({
          locationId, radiusM: Number(searchParams.get("radiusM")), populationSeries: [], mesh: null,
          urban: { poiTotalCount: Number(searchParams.get("radiusM")), poiFoodDrinkCount: 40, poiRetailCount: 60,
            poiPublicCultureCount: 20, roadPedestrianRatio: 0.2, roadTotalLengthM: 1400, overtureRelease: "合成" },
        })),
        "/locations": [...sites, venue].filter(site =>
          !searchParams.has("locationType") || site.locationType === searchParams.get("locationType")),
        "/pedestrian-counts": reads,
      }[pathname] ?? [];
    return {
      items: adjusted(items), dataClassification: "synthetic_fixture",
      provenance: [{ sourceName: "合成データ", datasetVersion: "fixture-1" }],
    };
  }
  return responseFor;
}

export async function loadConversation(page, origin, options = {}) {
  const { passthrough } = options;
  const responseFor = fixtureResponses(options);
  await page.route("**/*", async (route) => {
    const { origin: host, pathname, searchParams } = new URL(route.request().url());
    if (host !== origin) return route.abort();
    if (pathname === "/" || pathname.startsWith("/assets/") ||
        (pathname === "/conversation" && route.request().method() === "POST")) return passthrough ? passthrough(route) : route.continue();
    return route.fulfill({
      json: responseFor(pathname, searchParams),
      headers: pathname === "/forecast" ? {} : { "x-snapshot-version": "test" },
    });
  });
  await page.goto(origin + "/?copilot=chat&basemap=offline-grid&motion=reduce");
}
