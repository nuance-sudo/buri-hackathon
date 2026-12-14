import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isIsoDate } from "../contracts/dates.js";
import { issueTomorrow, readDayAhead } from "./day-ahead.js";
import { issueWeather } from "./weather-daily.js";
import { evaluateDay } from "./evaluate.js";
import { fetchPassages } from "./fetch.js";
import { issueAfternoon, issueOutlook, type EventClassification } from "./outlook.js";
import { expectedAt, history, rangeTargets, selectVersion, timestampJst } from "./receipts.js";
import type { Camera } from "./receipts.js";
import { updateToday } from "./update-today.js";
import type { Predict } from "./update-today.js";

const HOUR = 3600_000;
const dayAt = (time: number) => timestampJst(new Date(time).toISOString()).slice(0, 10);
const shift = (day: string, n: number) => dayAt(Date.parse(day) + n * 24 * HOUR);

interface DailyOptions {
  root: string;
  cameras: readonly Camera[];
  predict: Predict;
  now?: () => number;
  through?: string;
  offline?: boolean;
  hourlyDir?: string;
  annualRoot?: string;
  issueNow?: boolean;
  eventClassification?: EventClassification & { day: string };
  request?: typeof fetch;
}

// A tick has no historical issue-date parameter. Replays belong in backtest.py.
export async function dailyTick(options: DailyOptions) {
  const { root, cameras, predict, now = Date.now, through, issueNow, request } = options;
  if (through !== undefined && !isIsoDate(through)) throw new Error("Invalid last forecast date");
  const start = now();
  const today = dayAt(start);
  if (through && today > shift(through, 3)) return { day: today, finished: true, errors: [] };
  const paused = join(root, "network-paused.json");
  const offline = !!options.offline || existsSync(paused);
  const errors: string[] = [];
  const attempt = async <T>(name: string, run: () => Promise<T> | T) => {
    try { return await run(); }
    catch (error) { errors.push(name + ": " + (error instanceof Error ? error.message : String(error))); }
  };
  const reportGpuError = (day: string) => (error: unknown) => {
    const message = "GPU input " + day + ": " + (error instanceof Error ? error.message : String(error));
    if (!errors.includes(message)) errors.push(message);
  };
  const tomorrow = shift(today, 1);
  const archive = (day: string) => existsSync(join(root, "day-ahead", day, "gold_forecast.json"));
  const recent = [-1, -2, -3].map(offset => shift(today, offset));
  const released = recent.filter(day => (!through || day <= through) && Date.parse(expectedAt(day)) <= start);
  const acquisition = await attempt("acquisition", async () => {
    if (offline) return { status: existsSync(paused) ? "paused" : "offline" };
    const targets = released.flatMap(day => rangeTargets({ from: day, to: day }, cameras));
    const cutoff = timestampJst(new Date(start).toISOString());
    const due = targets.filter(target => {
      const { selected, latest } = selectVersion(history(root, target), cutoff);
      return selected?.status !== "available" && (!latest || start - Date.parse(latest.fetched_at_jst) >= HOUR);
    });
    if (!due.length) return { status: "current" };
    const result = await fetchPassages(root, due, { refresh: true, request, now, deadlineMs: start + 100_000 });
    if (result.stopped?.startsWith("Rate limit")) {
      mkdirSync(root, { recursive: true });
      writeFileSync(paused, JSON.stringify({ cutoff, reason: result.stopped }), { flag: "wx" });
    }
    if (result.stopped || result.http_error || result.transport_error || result.invalid_csv) {
      errors.push("acquisition: " + JSON.stringify(result));
    }
    return result;
  });

  // A delayed acquisition must never silently change the intended forecast date.
  if (dayAt(now()) !== today) throw new Error("Date changed during daily acquisition");
  const hour = Number(timestampJst(new Date(start).toISOString()).slice(11, 13));
  const forecast = (!through || tomorrow <= through) && (issueNow || hour >= 21 || archive(tomorrow))
    ? await attempt("forecast", () => issueTomorrow({
      root, cameras, predict, now, annualRoot: options.annualRoot,
      onAnnualError: error => errors.push("annual event: " + (error instanceof Error ? error.message : String(error))),
    })) : undefined;
  const weather = forecast ? await attempt("weather", () =>
    issueWeather(root, tomorrow, cameras, now, offline, request)) : undefined;
  const outlook = forecast && (issueNow || hour >= 21)
    ? await attempt("outlook", () => issueOutlook(root, tomorrow, now, offline, undefined,
      options.eventClassification?.day === tomorrow ? options.eventClassification : undefined)) : undefined;
  const evaluations = [];
  for (const day of released.filter(archive)) {
    const result = await attempt("evaluate " + day, () => evaluateDay({
      root, cameras, forecast: readDayAhead(root, day), now, onGpuError: reportGpuError(day),
    }));
    if (result) evaluations.push(result);
  }
  const intraday = (!through || today <= through) && hour >= 1 && hour < 23 && dayAt(now()) === today
    ? await attempt("intraday", () => updateToday({
      root, cameras, predict, offline: true, hourlyDir: options.hourlyDir, now,
    })) : undefined;
  const afternoon = hour === 12 && (!through || today <= through)
    ? await attempt("afternoon", () => issueAfternoon(root, today, cameras, now, offline)) : undefined;
  if (afternoon && afternoon.errors && Object.keys(afternoon.errors).length) {
    errors.push("afternoon weather: " + JSON.stringify(afternoon.errors));
  }
  return { day: today, finished: false, acquisition, forecast, weather, outlook, evaluations, intraday, afternoon, errors };
}
