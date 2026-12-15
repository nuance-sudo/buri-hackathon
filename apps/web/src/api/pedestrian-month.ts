import { useCallback, useEffect, useMemo, useState } from "react";
import type { AnalyticsResult, PedestrianDateSummary, PedestrianMapDay, PedestrianMapRow } from "../../../../src/contracts/models.js";
import { useApiRequest, VERSION_CHANGED } from "./client.js";
import { MonthCache } from "./month-cache.js";

type CalendarResult = AnalyticsResult<PedestrianDateSummary>;
type MonthlyResult = AnalyticsResult<PedestrianMapDay>;
type Request = ReturnType<typeof useApiRequest>;
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

// The date index is the version boundary for the map, comparison day and forecast.
export function usePedestrianCalendar() {
  const request = useApiRequest();
  const [revision, retry] = useState(0);
  const [state, setState] = useState<{
    request: Request; version?: string; result?: CalendarResult; error?: string;
  }>();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let busy = false;
    let version: string | undefined;
    async function refresh() {
      if (busy) return;
      busy = true;
      try {
        if (version) {
          const health = await request<{ snapshotVersion: string }>("health", undefined, signal);
          if (signal.aborted || health.result.snapshotVersion === version) return;
        }
        const index = await request<CalendarResult>("pedestrian-dates", undefined, signal);
        if (!index.version) throw new Error("カレンダーの配信版を確認できませんでした。");
        if (!signal.aborted) {
          version = index.version;
          setState({ request, ...index });
        }
      } catch (error) {
        if (!signal.aborted && !version) setState({ request, error: message(error) });
      } finally {
        busy = false;
      }
    }
    const checkVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    void refresh();
    const timer = window.setInterval(checkVisible, 5 * 60_000);
    document.addEventListener("visibilitychange", checkVisible);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", checkVisible);
    };
  }, [request, revision]);

  const dates = state?.request === request ? state : undefined;
  const cache = useMemo(() => {
    const version = dates?.version;
    if (!version) return;
    return new MonthCache<MonthlyResult>(async (month, signal) => {
      const data = await request<MonthlyResult>("pedestrian-counts", { month }, signal);
      if (data.version !== version) throw new Error(VERSION_CHANGED);
      return data.result;
    });
  }, [request, dates]);
  useEffect(() => () => cache?.clear(), [cache]);
  const reload = useCallback(() => retry(n => n + 1), []);
  return {
    dates, cache, reload,
    prefetch: (month: string) => {
      // A failed speculative read is retried on selection and never replaces the current map.
      void cache?.read(month).catch(() => {});
    },
  };
}

export function useDayCounts(cache: MonthCache<MonthlyResult> | undefined, date: string, enabled: boolean) {
  const month = enabled ? date.slice(0, 7) : "";
  const [state, setState] = useState<{
    cache: MonthCache<MonthlyResult>; month: string; result?: MonthlyResult; error?: string;
  }>();
  useEffect(() => {
    if (!cache || !month) return;
    let current = true;
    void cache.read(month).then(
      result => { if (current) setState({ cache, month, result }); },
      error => { if (current) setState({ cache, month, error: message(error) }); },
    );
    return () => { current = false; };
  }, [cache, month]);

  return useMemo(() => {
    if (!month || !state || state.cache !== cache || state.month !== month) return;
    if (!state.result) return { error: state.error };
    const items: PedestrianMapRow[] = [];
    for (const day of state.result.items) {
      if (day.observedDateJst !== date) continue;
      for (const [hourJst, passingCount, qualityFlag, noticeText] of day.hours) {
        items.push({ locationId: day.locationId, observedDateJst: date, hourJst, passingCount, qualityFlag, noticeText });
      }
    }
    return { result: { ...state.result, items } };
  }, [state, cache, month, date]);
}
