import type { ReactNode } from "react";

const icons: Record<string, ReactNode> = {
  trend: <path d="M3 18 10 11l4 4 7-9m-6 0h6v6" />,
  pulse: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5.5" /><circle cx="12" cy="12" r="2" /></>,
  heat: <path d="M13 2c2 5-3 6-2 9 1 1 3 0 4-2 3 3 5 6 3 9-3 5-11 5-14 0-2-4 1-7 3-10 0 3 1 4 2 4 0-4 3-6 4-10Z" />,
  difference: <><path d="M19 10c0 5-7 11-7 11s-7-6-7-11a7 7 0 1 1 14 0Z" /><circle cx="12" cy="10" r="2" /></>,
  columns: <path d="M3 21h18M5 21V11h3v10m3 0V4h3v17m3 0v-8h3v8" />,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M7 3v5m10-5v5M3 11h18" /></>,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2" /></>,
  snow: <path d="M12 2v20M3.34 7l17.32 10M3.34 17 20.66 7M9 4l3 3 3-3M9 20l3-3 3 3M4 10l4-1-1-4M17 19l-1-4 4-1M4 14l4 1-1 4M17 5l-1 4 4 1" />,
  rain: <path d="M5 15a4 4 0 1 1 1-8 6 6 0 0 1 11 2 3 3 0 1 1 2 6M8 17l-2 3m7-3-2 3m7-3-2 3" />,
  cloud: <path d="M6 19a5 5 0 1 1 1-10 6 6 0 0 1 11 2 4 4 0 1 1 1 8Z" />,
  layers: <path d="m2 8 10-5 10 5-10 5Zm0 4 10 5 10-5M2 16l10 5 10-5" />,
  north: <path d="m12 2 7 19-7-5-7 5Z" />,
  fit: <path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  chevron: <path d="m6 9 6 6 6-6" />,
  play: <path d="m8 4 12 8-12 8Z" />,
  pause: <path d="M8 4v16m8-16v16" />,
};
export function Icon({ name }: { name: string }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.65"
    strokeLinecap="round" strokeLinejoin="round">{icons[name]}</svg>;
}

export function Segment<T extends string | number>({ value, options, choose, label }: {
  value: T; options: readonly (readonly [T, string])[]; choose: (value: T) => void; label: string;
}) {
  return <div className="segment" role="group" aria-label={label}>{options.map(([id, text]) =>
    <button type="button" key={id} aria-pressed={value === id} onClick={() => choose(id)}>{text}</button>)}</div>;
}
