import "./preview.css";

function PinIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d="M12 2.25c-4.14 0-7.5 3.24-7.5 7.25 0 5.13 6.32 11.24 7.05 11.92a.68.68 0 0 0 .9 0c.73-.68 7.05-6.79 7.05-11.92 0-4.01-3.36-7.25-7.5-7.25Z"
        fill="#e03a3e"
      />
      <circle cx="12" cy="9.5" r="2.8" fill="#ffffff" />
    </svg>
  );
}

function ArrowIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false">
      <path
        d="M4.5 10h10.5m0 0-4-4m4 4-4 4"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function PreviewLogin({
  mode,
  busy,
  disabled,
  error,
  onLogin,
}: {
  mode: "team" | "public" | "event";
  busy: boolean;
  disabled: boolean;
  error: string;
  onLogin: () => void;
}) {
  return (
    <main className="preview-gate">
      <header className="preview-header">
        <div className="preview-header-inner">
          <div className="preview-header-brand">
            <img
              className="preview-header-logo"
              src="./assets/kanburi-header.png"
              alt="勘ぶり。"
              width={200}
              height={40}
            />
          </div>
          <div className="preview-badges">
            <span className="preview-pill preview-pill-team">
              <i aria-hidden="true" />
              {mode === "team" ? "チーム限定プレビュー" : mode === "event" ? "本日ログイン不要" : "富山の人流マップ"}
            </span>
          </div>
        </div>
      </header>

      <section className="preview-hero" aria-labelledby="preview-title">
        <div className="preview-hero-inner">
          <div className="preview-hero-copy">
            <p className="preview-area-tag">
              <PinIcon className="preview-pin-icon" />
              <span>富山駅 〜 総曲輪・西町</span>
            </p>

            <h1 id="preview-title" className="preview-headline">
              <span className="preview-headline-lead">その勘、</span>
              <span className="preview-headline-main">
                <span className="preview-phrase">データで</span>
                <span className="preview-phrase">確かめて</span>
                <span className="preview-phrase">みんまい？</span>
              </span>
            </h1>

            <p className="preview-desc">
              お昼に出店するなら、駅前と総曲輪のどっち？<br />地図で時間を変えて、人通りと市電の発車予定を見比べられます。
            </p>

            {error ? (
              <p className="preview-error" role="alert">
                {error}
              </p>
            ) : null}

            <div className="preview-actions">
              <button
                type="button"
                className="preview-btn"
                onClick={onLogin}
                disabled={disabled || busy}
                aria-busy={busy || undefined}
              >
                <span>{busy ? "確認中…" : mode === "event" ? "地図を開く" : "ログインして地図を開く"}</span>
                {!busy ? <ArrowIcon className="preview-btn-icon" /> : null}
              </button>
              <p className="preview-cognito-note">
                {mode === "event" ? "ぶり会議当日は、地図もAIへの質問もログイン不要です。"
                  : mode === "public" ? "初めての方はメールアドレスで登録できます。AIへの質問は1日30回まで。"
                  : "次の画面でチーム用アカウントを入力してください。"}
              </p>
              {mode === "public" && import.meta.env.VITE_CONVERSATION_TRACE === "true" &&
                <p className="preview-cognito-note">改善のため、端末だけで地図に反映した質問文も含め、質問・AIの判定・応答時間・集計条件・表示結果をAWSに記録します。端末で判断できない場合は入力途中でもAIに自動送信し、応答が届いた質問文が残ります。閲覧期限は7日です。「まちの動き」で停止できます。</p>}
            </div>
          </div>

          <div className="preview-hero-emblem">
            <div className="preview-logo-stage">
              <span className="preview-emblem-accent" aria-hidden="true">
                <PinIcon className="preview-emblem-pin" />
              </span>
              <div className="preview-logo-circle">
                <img
                  className="preview-logo"
                  src="./assets/kanburi-main.png"
                  alt=""
                  width={240}
                  height={240}
                />
              </div>
            </div>
          </div>
        </div>

        <img className="preview-skyline" src="./assets/toyama-skyline.svg" alt="" />
      </section>
    </main>
  );
}
