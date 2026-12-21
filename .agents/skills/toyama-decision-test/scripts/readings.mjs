// Independent check for the known complete intervals in the team snapshot.
// If the baseline is revised or incomplete, report it instead of filling holes with zero.
export function readings() {
  const days = new Map();
  let forecast, station, version;
  const pending = [];
  function capture(res) {
    const url = new URL(res.url());
    if (res.request().method() !== "GET" || !res.ok() ||
        !["/map-bootstrap", "/locations", "/forecast", "/pedestrian-counts"].includes(url.pathname)) return;
    pending.push(res.json().then(body => {
      const key = res.headers()["x-snapshot-version"];
      version ??= key;
      if (!key || key !== version) throw new Error();
      const bundle = url.pathname === "/map-bootstrap";
      const filter = url.searchParams.get("locationType");
      if (bundle || (url.pathname === "/locations" && (!filter || filter === "camera"))) {
        const locations = bundle ? body.locations.items : body.items;
        station = locations.filter(s => s.areaId === "1" && (filter === "camera" || s.locationType === "camera"))
          .map(s => s.locationId);
      }
      if (bundle || url.pathname === "/forecast") {
        forecast = (bundle ? body.forecast : body).days.find(d => d.day === "2026-12-19" && !d.recalculated);
      }
      if (bundle || url.pathname === "/pedestrian-counts") {
        for (const row of (bundle ? body.counts : body).items) {
          if (!days.has(row.observedDateJst)) days.set(row.observedDateJst, new Map());
          if (row.qualityFlag === "ok") days.get(row.observedDateJst).set(row.locationId + "/" + row.hourJst, row.passingCount);
        }
      }
      return true;
    }).catch(() => false));
  }
  const hours = Array.from({ length: 19 }, (_, i) => i + 5);
  function total(day, ids = station, slots = hours) {
    if (!ids?.length) throw new Error();
    let sum = 0;
    for (const id of ids) for (const h of slots) {
      const value = day === "forecast"
        ? forecast?.sites.find(s => s.locationId === id)?.predictions.latest[h]
        : days.get("2026-" + day)?.get(id + "/" + h);
      if (!Number.isFinite(value)) throw new Error();
      sum += Math.round(value);
    }
    return sum;
  }
  const fmt = n => n.toLocaleString("ja-JP");
  const count = n => fmt(n) + "件";
  const delta = (a, b) => [count(a), count(b), (b > a ? "+" : "") + count(b - a)];
  async function expected(id, i) {
    if (!(await Promise.all(pending)).every(Boolean)) throw new Error();
    if (id === "model") {
      const a = total("12-12", ["09"], [17]), b = total("12-19", ["09"], [17]);
      if (!a || b >= a) throw new Error();
      return [[count(a - b) + "少なかった"], [count(a), count(b), fmt(Math.round((a-b)*1000/a)/10) + "％減"],
        [fmt(Math.ceil(b * 0.05)) + "個"], [count(total("12-19", ["09"], [14]))]][i];
    }
    if (id === "saturday") {
      const b = total("12-19", station, [17]);
      if (!i) return [count(b)];
      const a = total("12-12", station, [17]);
      return i === 1 ? [count(a)] : delta(a, b);
    }
    if (id === "week") return i ? delta(total("01-09"), total("01-16")) : [count(total("01-09"))];
    if (id === "forecast") return i ? [] : delta(total("forecast"), total("12-19"));
    if (id === "weekday") return [count([14,15,16,17,18].reduce((n,d) => n + total("12-" + d, ["06"]), 0) / 5)];
    throw new Error();
  }
  return { capture, expected };
}
