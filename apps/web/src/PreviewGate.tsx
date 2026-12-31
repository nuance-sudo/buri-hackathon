import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { InMemoryWebStorage, UserManager, WebStorageStateStore } from "oidc-client-ts";
import { PreviewAuthProvider } from "./api/client.js";
import { PreviewLogin } from "./PreviewLogin.js";
import { edgeOriginAllowed } from "./api/edge-origin.js";

const publicSite = import.meta.env.VITE_PUBLIC_SITE === "true";
const apiOrigin = import.meta.env.VITE_API_ORIGIN;
const domain = import.meta.env.VITE_LOGIN_ORIGIN;
const clientId = import.meta.env.VITE_COGNITO_CLIENT_ID;
const pool = import.meta.env.VITE_COGNITO_POOL_ID;
const redirect = `${location.origin}/`;
const configured = (/^https:\/\/[a-z0-9]+\.execute-api\.ap-northeast-1\.amazonaws\.com$/.test(apiOrigin)
  || (publicSite && /^https:\/\/[a-z0-9]+\.[a-z0-9]+\.lambda-web\.ap-northeast-1\.on\.aws$/.test(apiOrigin))
  || edgeOriginAllowed(apiOrigin))
  && /^https:\/\/toyama-preview-[a-z0-9]+\.auth\.ap-northeast-1\.amazoncognito\.com$/.test(domain)
  && /^ap-northeast-1_[A-Za-z0-9]+$/.test(pool) && !!clientId;
const authority = `https://cognito-idp.ap-northeast-1.amazonaws.com/${pool}`;
const manager = configured ? new UserManager({
  authority, client_id: clientId, redirect_uri: redirect,
  response_type: "code", scope: "openid toyama-preview/read",
  extraQueryParams: publicSite ? { lang: "ja" } : {},
  metadata: {
    issuer: authority,
    authorization_endpoint: `${domain}/oauth2/authorize`,
    token_endpoint: `${domain}/oauth2/token`,
    revocation_endpoint: `${domain}/oauth2/revoke`,
  },
  // Only the pending PKCE exchange survives the cross-origin redirect.
  stateStore: new WebStorageStateStore({ store: sessionStorage }),
  userStore: new WebStorageStateStore({ store: new InMemoryWebStorage() }),
  automaticSilentRenew: true,
  loadUserInfo: false,
  requestTimeoutInSeconds: 15,
}) : undefined;

const callback = new URLSearchParams(location.search);
const returning = callback.has("code") || callback.has("error");

const Chat = lazy(() => import("./conversation/ConversationMap.js").then(m => ({ default: m.ConversationMap })));

export function PreviewGate() {
  const ending = useRef(false);
  const [eventOpen, setEventOpen] = useState(false);
  const [checking, setChecking] = useState(publicSite && configured);
  const [guest, setGuest] = useState(false);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(returning && !!manager);
  const [error, setError] = useState(manager ? "" : "ログイン設定を確認してください。");

  useEffect(() => {
    if (!publicSite || !configured) return;
    const controller = new AbortController();
    let timer: number;
    async function refresh() {
      try {
        const response = await fetch(apiOrigin + "/event/status", {
          credentials: "omit", redirect: "error", cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        });
        if (!response.ok) throw new Error();
        const { open, nextChangeMs } = await response.json();
        if (controller.signal.aborted) return;
        const active = open === true && Number.isFinite(nextChangeMs) && nextChangeMs > 0;
        setEventOpen(active);
        if (!active) setGuest(false);
        if (nextChangeMs > 0) timer = window.setTimeout(refresh, Math.min(nextChangeMs + 100, 86400000));
      } catch {
        if (controller.signal.aborted) return;
        setGuest(false);
        setEventOpen(false);
        timer = window.setTimeout(refresh, 60000);
      } finally {
        if (!controller.signal.aborted) setChecking(false);
      }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, []);

  useEffect(() => {
    if (!manager) return;
    const loaded = manager.events.addUserLoaded(user => {
      if (ending.current) return;
      setToken(user.access_token);
      setBusy(false);
    });
    const expired = manager.events.addAccessTokenExpired(endSession);
    if (returning) {
      const url = location.href;
      history.replaceState(null, "", "/");
      void manager.signinRedirectCallback(url).catch(() => {
        setError("ログインを完了できませんでした。もう一度お試しください。");
        setBusy(false);
      });
    }
    return () => { loaded(); expired(); };
  }, []);

  function endSession() {
    if (guest) {
      setGuest(false);
      setEventOpen(false);
      setError("イベント公開が終了しました。ログインして地図を開けます。");
      return;
    }
    ending.current = true;
    setToken("");
    setError("セッションが終了しました。もう一度ログインしてください。");
    void manager?.removeUser();
  }

  async function login() {
    if (!manager || busy) return;
    setBusy(true);
    setError("");
    try {
      await manager.signinRedirect({ nonce: crypto.randomUUID() });
    } catch {
      setError("ログイン画面に接続できませんでした。");
      setBusy(false);
    }
  }

  async function logout() {
    if (!manager || ending.current) return;
    ending.current = true;
    setBusy(true);
    setToken("");
    manager.stopSilentRenew();
    try {
      await manager.revokeTokens(["refresh_token"]);
    } catch {
      // Still clear local state and the Cognito session if revocation is unavailable.
    }
    await manager.removeUser();
    const query = new URLSearchParams({ client_id: clientId, logout_uri: redirect });
    location.replace(`${domain}/logout?${query}`);
  }

  const auth = useMemo(() => ({
    apiOrigin, token, guest, eventOpen, onUnauthorized: endSession, logout: guest ? undefined : logout,
  }), [token, guest, eventOpen]);
  if (!token && !guest) return <PreviewLogin mode={eventOpen ? "event" : publicSite ? "public" : "team"}
    busy={busy || checking} disabled={!manager} error={eventOpen ? "" : error} onLogin={eventOpen ? () => setGuest(true) : login} />;
  return <PreviewAuthProvider value={auth}>
    <Suspense fallback={<main role="status">会話地図を開いています…</main>}>
      <Chat />
    </Suspense>
  </PreviewAuthProvider>;
}
