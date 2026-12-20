import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { App } from "./App.js";
import { InMemoryWebStorage, UserManager, WebStorageStateStore } from "oidc-client-ts";
import { PreviewAuthProvider } from "./api/client.js";
import { PreviewLogin } from "./PreviewLogin.js";

const apiOrigin = import.meta.env.VITE_API_ORIGIN;
const domain = import.meta.env.VITE_LOGIN_ORIGIN;
const clientId = import.meta.env.VITE_COGNITO_CLIENT_ID;
const pool = import.meta.env.VITE_COGNITO_POOL_ID;
const redirect = `${location.origin}/`;
const configured = /^https:\/\/[a-z0-9]+\.execute-api\.ap-northeast-1\.amazonaws\.com$/.test(apiOrigin)
  && /^https:\/\/toyama-preview-[a-z0-9]+\.auth\.ap-northeast-1\.amazoncognito\.com$/.test(domain)
  && /^ap-northeast-1_[A-Za-z0-9]+$/.test(pool) && !!clientId;
const authority = `https://cognito-idp.ap-northeast-1.amazonaws.com/${pool}`;
const manager = configured ? new UserManager({
  authority, client_id: clientId, redirect_uri: redirect,
  response_type: "code", scope: "openid toyama-preview/read",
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

type PreviewView = "chat" | "map";

function previewViewFromSearch(search: URLSearchParams): PreviewView {
  const copilot = search.get("copilot");
  if (copilot === "chat") return "chat";
  if (copilot === "map" || copilot === "1" || search.has("date")) return "map";
  return "chat";
}

function previewViewFromState(state: unknown): PreviewView | undefined {
  return state === "chat" || state === "map" ? state : undefined;
}

const Chat = lazy(() => import("./conversation/ConversationMap.js").then(m => ({ default: m.ConversationMap })));

export function PreviewGate() {
  const [chat, setChat] = useState(returning || previewViewFromSearch(callback) === "chat");
  function showChat(enabled: boolean) {
    history.replaceState(null, "", enabled ? "/" : "/?copilot=map");
    setChat(enabled);
  }
  const ending = useRef(false);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(returning && !!manager);
  const [error, setError] = useState(manager ? "" : "ログイン設定を確認してください。");

  useEffect(() => {
    if (!manager) return;
    let restoring = returning;
    const loaded = manager.events.addUserLoaded(user => {
      if (ending.current) return;
      // Restore only this known view from the validated OIDC state, never a redirect URL.
      if (restoring) {
        restoring = false;
        const restored = previewViewFromState(user.state);
        if (restored) showChat(restored === "chat");
      }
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
      await manager.signinRedirect({ nonce: crypto.randomUUID(), state: chat ? "chat" : "map" });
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

  const auth = useMemo(() => ({ apiOrigin, token, onUnauthorized: endSession, logout }), [token]);
  if (!token) return <PreviewLogin busy={busy} error={error} onLogin={login} />;
  return <PreviewAuthProvider value={auth}>
    {chat
      ? <Suspense fallback={<main role="status">会話地図を開いています…</main>}>
          <Chat onShowMap={() => showChat(false)} />
        </Suspense>
      : <App onShowChat={() => showChat(true)} />}
  </PreviewAuthProvider>;
}
