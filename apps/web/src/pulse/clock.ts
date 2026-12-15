export type PlaybackMode = "fixed" | "playing" | "paused";
export const durations = [20, 30, 60, 180] as const;
export type Duration = typeof durations[number];
export const defaultDuration: Duration = 30;

// Service time in seconds since midnight. Fixed mode loops inside the selected hour.
export function advance(seconds: number, ms: number, mode: PlaybackMode, first: number, duration: Duration) {
  if (mode === "paused") return seconds;
  const start = mode === "fixed" ? Math.floor(seconds / 3600) * 3600 : first * 3600;
  const span = mode === "fixed" ? 3600 : 86400 - start;
  const rate = mode === "fixed" ? 12 : span / duration;
  return start + (seconds - start + ms * rate / 1000) % span;
}

export function timeText(seconds: number) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60]
    .map(n => String(n).padStart(2, "0")).join(":");
}
