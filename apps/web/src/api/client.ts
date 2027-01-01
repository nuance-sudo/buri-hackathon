import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { ErrorResponse } from "../../../../src/api/errors.js";
import { apiUrl } from "./url.js";
import type { ApiQuery } from "./url.js";

export interface PreviewAuthValue {
  readonly apiOrigin: string;
  readonly token: string;
  readonly onUnauthorized: () => void;
  readonly eventOpen?: boolean;
  readonly guest?: boolean;
  readonly logout?: () => void;
}

const PreviewAuthContext = createContext<PreviewAuthValue | null>(null);
export const PreviewAuthProvider = PreviewAuthContext.Provider;

export function usePreviewAuth() {
  return useContext(PreviewAuthContext);
}

export function usePreviewLogout() {
  return useContext(PreviewAuthContext)?.logout;
}

export const VERSION_CHANGED = "配信版の切り替え中です。人流を再取得してください。";
interface Snapshot { readonly version?: string }

export function useApiRequest() {
  const auth = useContext(PreviewAuthContext);
  return useCallback(async <T>(path: string, query: ApiQuery | undefined, signal: AbortSignal) => {
    const key = apiUrl(auth?.guest ? "event/" + path : path, query, auth?.apiOrigin ?? import.meta.env.VITE_API_ORIGIN);
    const init: RequestInit = { signal };
    if (auth) {
      if (new URL(key).origin !== auth.apiOrigin) throw new Error("接続先を確認してください。");
      if (!auth.guest) init.headers = { Authorization: `Bearer ${auth.token}` };
      init.redirect = "error";
      init.credentials = "omit";
    }
    let response = await fetch(key, init);
    // Read-only team API. The paid conversation POST has its own request path.
    if (auth && response.status === 503 && !signal.aborted) {
      await response.body?.cancel();
      await new Promise(resolve => setTimeout(resolve, 600));
      signal.throwIfAborted();
      response = await fetch(key, init);
    }
    if (!signal.aborted && response.status === 401) auth?.onUnauthorized();
    const payload = await response.json().catch(() => undefined) as T | ErrorResponse | undefined;
    if (!response.ok) {
      const error = (payload as ErrorResponse | undefined)?.error;
      throw Object.assign(new Error(error ? `${error.code} · ${error.message}` : `HTTP ${response.status}`),
        { status: response.status });
    }
    if (!payload) throw new Error("分析 API の応答を読み込めませんでした。");
    return { result: payload as T, version: response.headers.get("x-snapshot-version") ?? undefined };
  }, [auth]);
}

export function useApi<T>(path: string, query?: ApiQuery, enabled = true, snapshot?: Snapshot) {
  const request = useApiRequest();
  const key = enabled ? apiUrl(path, query) : "";
  const [state, setState] = useState<{
    request: typeof request; key: string; snapshot?: Snapshot; result?: T; error?: string; version?: string;
  }>();

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const { signal } = controller;
    const scope = { request, key, snapshot };
    async function load() {
      try {
        const data = await request<T>(path, query, signal);
        if (snapshot?.version && data.version !== snapshot.version) throw new Error(VERSION_CHANGED);
        if (!signal.aborted) setState({ ...scope, ...data });
      } catch (error) {
        if (!signal.aborted) setState({ ...scope, error: error instanceof Error ? error.message : String(error) });
      }
    }
    void load();
    return () => controller.abort();
  }, [key, request, snapshot]);
  return state?.key === key && state.request === request && state.snapshot === snapshot ? state : undefined;
}
