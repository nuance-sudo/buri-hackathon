export const EVENT_START_MS = Date.parse("2027-01-09T00:00:00+09:00");
export const EVENT_END_MS = Date.parse("2027-01-10T00:00:00+09:00");

export function isEventOpen(now = Date.now()) {
  return process.env.PUBLIC_EVENT === "burikaigi2027" && now >= EVENT_START_MS && now < EVENT_END_MS;
}
