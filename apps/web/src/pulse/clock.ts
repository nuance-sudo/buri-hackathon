export type PlaybackMode = "playing" | "paused";
export const durations = ["realistic", 20, 30, 60, 180] as const;
export type Duration = typeof durations[number];
export const defaultDuration: Duration = "realistic";

function spanSeconds(first: number) {
  return (24 - first) * 3600;
}

export function loopDuration(first: number, duration: Duration) {
  return duration === "realistic" ? spanSeconds(first) / 12 : duration;
}

export function advance(seconds: number, ms: number, mode: PlaybackMode, first: number, duration: Duration) {
  if (mode === "paused") return seconds;
  const start = first * 3600;
  const span = spanSeconds(first);
  const rate = span / loopDuration(first, duration);
  return start + (Math.max(0, seconds - start) + ms * rate / 1000) % span;
}

export function timeText(seconds: number) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60]
    .map(n => String(n).padStart(2, "0")).join(":");
}
