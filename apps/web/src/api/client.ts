import { createContext, useContext, useEffect, useState } from "react";
import type { ErrorResponse } from "../../../../src/api/errors.js";
import { apiUrl } from "./url.js";
import type { ApiQuery } from "./url.js";

export interface PreviewAuthValue {
  readonly apiOrigin: string;
  readonly token: string;
  readonly onUnauthorized: () => void;
  readonly logout: () => void;
}

const PreviewAuthContext = createContext<PreviewAuthValue | null>(null);
export const PreviewAuthProvider = PreviewAuthContext.Provider;

export function usePreviewLogout() {
  return useContext(PreviewAuthContext)?.logout;
}

export function useApi<T>(path: string, query?: ApiQuery, enabled = true) {
  const previewAuth = useContext(PreviewAuthContext);
  const origin = previewAuth?.apiOrigin ?? import.meta.env.VITE_API_ORIGIN;
  const key = enabled ? apiUrl(path, query, origin) : "";
  const [state, setState] = useState<{ key: string; result?: T; error?: string }>();

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    async function load() {
      try {
        const init: RequestInit = { signal: controller.signal };
        if (previewAuth) {
          if (new URL(key).origin !== previewAuth.apiOrigin) throw new Error("接続先を確認してください。");
          init.headers = { Authorization: `Bearer ${previewAuth.token}` };
          init.redirect = "error";
          init.credentials = "omit";
        }
        const response = await fetch(key, init);
        if (!controller.signal.aborted && response.status === 401) previewAuth?.onUnauthorized();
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
  }, [key, previewAuth]);
  return state?.key === key ? state : undefined;
}
