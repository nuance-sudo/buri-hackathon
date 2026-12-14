import { useMemo, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { PreviewAuthProvider } from "./api/client.js";
import "./preview.css";

const origin = import.meta.env.VITE_API_ORIGIN;
const configured = /^https:\/\/[a-z0-9]+\.execute-api\.ap-northeast-1\.amazonaws\.com$/.test(origin);

export function PreviewGate({ children }: { children: ReactNode }) {
  const [input, setInput] = useState("");
  const [token, setToken] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const auth = useMemo(() => ({
    apiOrigin: origin,
    token,
    onUnauthorized() {
      setToken("");
      setError("アクセスコードを再入力してください。");
    },
  }), [token]);

  if (token) return <PreviewAuthProvider value={auth}>{children}</PreviewAuthProvider>;
  const displayError = configured ? error : "プレビュー API の接続先を確認してください。";

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (checking || !configured) return;
    const code = input.trim();
    setInput("");
    if (!/^[a-zA-Z0-9]{32}$/.test(code)) {
      setError("アクセスコードを確認してください。");
      return;
    }
    setChecking(true);
    setError("");
    try {
      const response = await fetch(`${origin}/health`, {
        headers: { Authorization: `Bearer ${code}` },
        redirect: "error",
        credentials: "omit",
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 401) {
        setError("アクセスコードを確認してください。");
      } else if (response.ok && (await response.json()).status === "ok") {
        setToken(code);
      } else {
        setError(`プレビュー API に接続できませんでした（HTTP ${response.status}）。`);
      }
    } catch {
      setError("プレビュー API に接続できませんでした。通信環境を確認してください。");
    } finally {
      setChecking(false);
    }
  }

  return (
    <main className="preview-gate" aria-labelledby="preview-gate-title">
      <section className="preview-gate-card">
        <div className="preview-gate-header">
          <div className="preview-gate-badges">
            <span className="preview-gate-badge">チーム限定プレビュー</span>
            <span className="preview-gate-badge preview-gate-badge-synthetic">合成データ</span>
          </div>
          <h1 id="preview-gate-title" className="preview-gate-title">TOYAMA PULSE</h1>
          <p className="preview-gate-subtitle">富山駅 – 総曲輪・西町</p>
        </div>

        <p className="preview-gate-description">
          人流と路面電車の表示を合成データで試せます。先ほどの認証で使ったパスワードをもう一度入力してください。
        </p>

        <form className="preview-gate-form" onSubmit={handleSubmit} noValidate aria-busy={checking}>
          <label className="preview-gate-label" htmlFor="preview-access-code">
            プレビュー用アクセスコード
          </label>
          <input
            id="preview-access-code"
            className="preview-gate-input"
            name="preview-access-code"
            type="password"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="アクセスコードを入力"
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              if (error) setError("");
            }}
            disabled={checking || !configured}
            aria-invalid={Boolean(displayError)}
            aria-describedby={displayError ? "preview-gate-error" : undefined}
            autoFocus
          />

          {displayError && (
            <p id="preview-gate-error" className="preview-gate-error" role="alert">
              {displayError}
            </p>
          )}

          <button
            type="submit"
            className="preview-gate-submit"
            disabled={checking || !configured}
          >
            {checking ? "確認中…" : "プレビューを開く"}
          </button>
        </form>

        <p className="preview-gate-note">
          ページを再読み込みすると、アクセスコードの再入力が必要です。
        </p>
      </section>
    </main>
  );
}
