import "./preview.css";

export function PreviewLogin({
  busy,
  error,
  onLogin,
}: {
  busy: boolean;
  error: string;
  onLogin: () => void;
}) {
  return (
    <main className="preview-gate">
      <svg className="preview-map" viewBox="0 0 1200 760" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <g fill="none" strokeLinecap="round" strokeLinejoin="round">
          <path d="M-40 540 H200 L360 380 H840 L1010 210 H1240" stroke="#69def0" strokeOpacity=".24" strokeWidth="2.5" />
          <path d="M200 -20 V220 L360 380 M200 540 V780" stroke="#80e6cc" strokeOpacity=".22" strokeWidth="2" />
          <path d="M360 380 L470 270 H730 L840 380 L730 490 H470 Z" stroke="#80e6cc" strokeOpacity=".34" strokeWidth="2.5" />
          <path d="M730 270 L890 110 V-20 M730 490 L890 650 H1240" stroke="#88aaf9" strokeOpacity=".22" strokeWidth="2" strokeDasharray="6 7" />
        </g>
        <g fill="#0b171d" stroke="#80e6cc" strokeOpacity=".5" strokeWidth="2">
          <circle cx="200" cy="220" r="4.5" /><circle cx="200" cy="540" r="4.5" />
          <circle cx="360" cy="380" r="6" /><circle cx="470" cy="270" r="4.5" />
          <circle cx="730" cy="270" r="5" /><circle cx="840" cy="380" r="6" />
          <circle cx="730" cy="490" r="5" /><circle cx="470" cy="490" r="4.5" />
          <circle cx="890" cy="110" r="4.5" /><circle cx="1010" cy="210" r="4.5" />
          <circle cx="890" cy="650" r="4.5" />
        </g>
      </svg>
      <section className="preview-card" aria-labelledby="preview-title">
        <div className="preview-badges">
          <span className="preview-pill preview-pill-team"><i aria-hidden="true" />チーム限定プレビュー</span>
          <span className="preview-pill preview-pill-synth">合成データ</span>
        </div>
        <div className="preview-brand">
          <span className="preview-mark" aria-hidden="true"><i /><i /><i /></span>
          <div>
            <h1 id="preview-title">TOYAMA PULSE</h1>
            <p className="preview-sub">富山駅 – 総曲輪・西町</p>
          </div>
        </div>
        <p className="preview-desc">
          地図で時間帯を選んで、人の通行量と路面電車の予定本数を見比べられます。
        </p>
        {error ? <p className="preview-error" role="alert">{error}</p> : null}
        <button type="button" className="preview-btn" onClick={onLogin} disabled={busy} aria-busy={busy || undefined}>
          {busy ? "確認中…" : "Cognito でログイン"}
        </button>
      </section>
    </main>
  );
}
