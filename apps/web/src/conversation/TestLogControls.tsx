import type { TestLogLimitReason } from "../../../../src/conversation/test-log.js";
import "./test-log.css";

interface Props {
  assist?: boolean;
  state: {
    status: "idle" | "starting" | "active" | "stopping" | "stopped" | "failed";
    id?: string;
    saved: number;
    pending: number;
    marked: boolean;
    reason?: TestLogLimitReason;
  };
  stop: () => void;
  mark: () => void;
  dismiss: () => void;
}

const limitCopy: Record<TestLogLimitReason, { title: string; detail: string }> = {
  global_daily_limit: {
    title: "テスト記録を省略（本日の全体上限）",
    detail: "今日の記録開始回数が全体で100回に達しました。地図と会話は引き続き使えます。",
  },
  user_daily_limit: {
    title: "テスト記録を省略（本日の個人上限）",
    detail: "今日の記録開始回数が10回に達しました。地図と会話は引き続き使えます。",
  },
};

export function TestLogControls({ state, stop, mark, dismiss, assist }: Props) {
  const { status, id, saved, pending, marked, reason } = state;
  if (status === "idle") return null;

  const active = status === "active";
  const finished = status === "stopped" || status === "failed";
  const limit = status === "failed" && reason ? limitCopy[reason] : undefined;
  return <section className="test-log-controls" aria-label="テスト記録">
    <div className="test-log-status" role="status">
      <strong>{active ? (assist ? "質問文・集計条件・表示結果を記録中" : "質問・回答を改善用に記録中")
        : status === "starting" ? "テスト記録を準備中…"
        : status === "stopping" ? "保存中…"
        : status === "stopped" ? "記録終了"
        : limit ? limit.title : "記録を中断"}</strong>
      {id && <span>番号 <code>{id}</code></span>}
      {status !== "starting" && !limit && <span>保存済み {saved}件{pending > 0 && !finished && `・待ち ${pending}件`}</span>}
    </div>
    {finished ? <div className="test-log-actions">
      <span>{limit ? limit.detail
        : status === "failed"
          ? "一部の操作を保存できなかった可能性があります。地図は引き続き使えます。"
          : id ? "番号を控えて開発者にお知らせください。" : "このタブでは記録しません。"}</span>
      <button type="button" aria-label="テスト記録の案内を閉じる" onClick={dismiss}>閉じる</button>
    </div> : status !== "stopping" && <div className="test-log-actions">
      <details>
        <summary>記録内容</summary>
        <p>{assist ? "質問文、AIの判定・回答文、応答時間、失敗や取り消し、確定した集計条件、画面の結論と主な数値"
          : "質問文、回答の冒頭、地図条件、判定経路、所要時間、エラー種別"}をAWSに保存し、開発者が改善に使います。個人情報は入力しないでください。</p>
        {assist && <p>端末だけで処理した文も、地図に反映すると保存します。端末で判断できない場合は入力途中でもAIに自動送信し、応答が届いた質問文を保存します。取り消しや失敗の場合、自動送信した文は保存しません。</p>}
        <p>最初の操作から最長60分、印を含めて100件までです。パネルを閉じても続き、再読み込みやログアウトで終了します。7日で閲覧期限を迎え、順次削除されます。終了を選ぶと、このタブでは再開しません。</p>
      </details>
      {active && <button type="button" onClick={mark} disabled={marked || saved + pending === 0}>
        {marked ? "印を付けました" : "直前に印"}
      </button>}
      <button type="button" onClick={stop}>記録を終了</button>
    </div>}
  </section>;
}
