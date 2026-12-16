export type Point = [number, number];
export type MotionData = {
  uid: string; start: string; end: string; exceptions: Record<string, string>;
  patterns: Record<string, [Point[], number[]]>;
  runs: [string, string, number[]][];
  paths: Record<string, Point[][]>;
};
export type Crowd = { locationId: string; colors: readonly string[]; counts: readonly number[] };
type Sample = { site: { locationId: string }; value: number | null };
export type Track = { points: Point[]; distances: number[]; length: number };
export function track(points: Point[]): Track {
  const distances = [0];
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    length += Math.hypot((points[i][0] - points[i-1][0]) * 89300, (points[i][1] - points[i-1][1]) * 111000);
    distances.push(length);
  }
  return { points, distances, length };
}

export function locate(path: Track, distance: number): Point {
  let i = 1;
  const d = Math.min(path.length, Math.max(0, distance));
  while (i < path.points.length - 1 && path.distances[i] < d) i++;
  const a = path.points[i-1], b = path.points[i];
  const t = (d - path.distances[i-1]) / (path.distances[i] - path.distances[i-1] || 1);
  return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
}

export function service(data: MotionData, date: string, uid?: string | null) {
  const key = date.replaceAll("-", "");
  if (!uid || uid.split("-")[0] !== data.uid || key < data.start || key > data.end) return null;
  const day = new Date(date + "T00:00:00Z").getUTCDay();
  if (!Number.isFinite(day)) return null;
  return data.exceptions[key] ?? (day === 0 || day === 6 ? "土日祝" : "平日");
}

export function schedule(data: MotionData, calendar: string | null, hour: number) {
  const lines = new Map<string, Track>();
  return data.runs.flatMap(([id, day, times]) => {
    if (calendar !== day || times[0] >= (hour + 1) * 3600 || times[times.length - 1] <= hour * 3600) return [];
    const [points, indices] = data.patterns[id];
    const path = lines.get(id) ?? track(points);
    lines.set(id, path);
    return [{ id, times, path, distances: indices.map(i => path.distances[i]) }];
  });
}

export function vehicles(runs: ReturnType<typeof schedule>, seconds: number) {
  return runs.flatMap(({ id, times, path, distances }) => {
    if (seconds < times[0] || seconds >= times[times.length - 1]) return [];
    const i = times.findIndex(t => t > seconds);
    const t = (seconds - times[i-1]) / (times[i] - times[i-1]);
    const d = distances[i-1] + t * (distances[i] - distances[i-1]);
    return [{ id, position: locate(path, d), back: locate(path, d - 7), front: locate(path, d + 7) }];
  });
}

// Symbols illustrate relative flow. They are neither unique people nor observed trajectories.
export function pedestrians(data: MotionData, samples: readonly Sample[], crowd?: Crowd) {
  return samples.flatMap(({ site, value }) => {
    const paths = data.paths[site.locationId]?.map(track);
    if (!paths?.length || value == null || !Number.isFinite(value) || value <= 0) return [];
    const count = Math.min(32, Math.ceil(value / 50));
    // Sample the cumulative distribution at evenly spaced midpoints, including unclassified passages.
    const selected = crowd?.locationId === site.locationId ? crowd : undefined;
    return Array.from({ length: count }, (_, i) => {
      const path = paths[i % paths.length];
      const seed = i * 0.618034 + Number(site.locationId) * 0.371;
      let color: string | undefined;
      if (selected) {
        let position = (i + 0.5) * value / count;
        const group = selected.counts.findIndex(n => (position -= n) < 0);
        color = selected.colors[group] ?? "#9daeb6";
      } else if (crowd) color = "#849ca5";
      return { color, path, offset: (seed % 1) * path.length * 2, speed: 1.1 + (seed % 0.55) };
    });
  });
}

export function walker(w: ReturnType<typeof pedestrians>[number], seconds: number) {
  const d = (w.offset + seconds * w.speed) % (2 * w.path.length);
  return locate(w.path, w.path.length - Math.abs(w.path.length - d));
}
