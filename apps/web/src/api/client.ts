import { useEffect, useState } from "react";
import type { ErrorResponse } from "../../../../src/api/errors.js";
import { apiUrl } from "./url.js";
import type { ApiQuery } from "./url.js";

export function useApi<T>(path: string, query?: ApiQuery, enabled = true) {
  const key = enabled ? apiUrl(path, query, import.meta.env.VITE_API_ORIGIN) : "";
  const [state, setState] = useState<{ key: string; result?: T; error?: string }>();
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(key, { signal: controller.signal });
        const payload = await response.json().catch(() => undefined) as T | ErrorResponse | undefined;
        if (!response.ok) {
          const error = (payload as ErrorResponse | undefined)?.error;
          throw new Error(error ? `${error.code} · ${error.message}` : `HTTP ${response.status}`);
        }
        if (!payload) throw new Error("分析 API の応答を読み込めませんでした。");
        if (!controller.signal.aborted) setState({ key, result: payload as T });
      } catch (error) {
        if (!controller.signal.aborted) setState({ key, error: error instanceof Error ? error.message : String(error) });
      }
    }
    void load();
    return () => controller.abort();
  }, [key]);
  return state?.key === key ? state : undefined;
}
