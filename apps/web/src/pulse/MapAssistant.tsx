import { useState } from "react";
import type { AnalyticsResult, Location, PedestrianCount, TramAccess } from "../../../../src/contracts/models.js";
import { useApi } from "../api/client.js";
import type { TramFeed } from "../tram/analysis.js";
import { ageSlots } from "./attributes.js";
import { measuredSlots } from "./analysis.js";
import "./copilot.css";
import { comparePassages, compareStops, type Answer, type Intent } from "./copilot-analysis.js";

const questions: [Intent, string][] = [
  ["age", "30代のピークは？"], ["total", "全体のピークは？"],
  ["compare", "今の2地点を比較"], ["tram", "最寄りの電停は？"],
];

interface Props {
  date: string; hour: number; age: number | null; pair: [Location, Location];
  totals?: Parameters<typeof measuredSlots>[0]; details?: AnalyticsResult<PedestrianCount>;
  stops: readonly Location[]; feed: TramFeed; snapshot?: { version?: string };
  source: string; onClose: () => void;
  apply: (hour: number, age: number | null) => () => void;
}

export function MapAssistant({ date, hour, age, pair, totals, details, stops, feed, snapshot, source, onClose, apply }: Props) {
  const access = useApi<AnalyticsResult<TramAccess>>("location-tram-access", undefined, true, snapshot);
  const [active, setActive] = useState<Intent>();
  const [answer, setAnswer] = useState<Answer>();
  const [undo, setUndo] = useState<() => void>();
  const ask = (intent: Intent) => {
    setActive(intent);
    if (intent === "tram") {
      if (!access?.result || !stops.length) {
        setAnswer({ title: "電停を比較できません", rows: [], source: "地点別電車アクセス",
          note: access?.error ? "電停情報の取得に失敗しました。" : "電停情報を確認してから再度お試しください。" });
        return;
      }
      const comparison = compareStops(pair, access.result.items, stops, feed, hour,
        access.result.provenance.map(p => p.sourceName).join("・") + " / ダイヤ版 " + (feed.feedVersion ?? "なし"));
      if (!comparison) {
        setAnswer({ title: "電停を比較できません", rows: [], source: "地点別電車アクセス",
          note: "2地点の最寄り電停がそろっていません。" });
        return;
      }
      setAnswer(comparison);
      const restore = apply(hour, age);
      setUndo(() => restore);
      return;
    }
    const group = intent === "age" ? 3 : intent === "total" ? null : age;
    const slots = group === null ? measuredSlots(totals ?? []) : ageSlots(details?.items ?? [], date, pair, group);
    const result = comparePassages(pair, slots, hour, group, intent !== "compare",
      group === null ? source : details?.provenance.map(p => p.sourceName).join("・") || source);
    setAnswer(result.answer);
    if (result.hour !== undefined) {
      const restore = apply(result.hour, group);
      setUndo(() => restore);
    }
  };
  return <section className="pulse-copilot" aria-label="地図に聞く">
    <header><h2>地図に聞く</h2><span>操作モック</span>
      <button type="button" onClick={onClose}>閉じる</button>
    </header>
    <div className="copilot-body">
      <p><time>{date}</time> · {pair.map(site => site.displayName).join(" と ")}</p>
      <div className="copilot-asks" role="group" aria-label="定型質問">
        {questions.map(([key, label]) => <button type="button" key={key} aria-pressed={active === key}
          onClick={() => ask(key)}>{label}</button>)}
      </div>
      <div aria-live="polite">
        {answer ? <article>
          <h3>{answer.title}</h3>
          <dl>{answer.rows.map(([label, value], index) =>
            <div key={index}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
          <p>{answer.note}</p>
          <details key={active}><summary>出典</summary>{answer.source}</details>
        </article> : <p>ピークを選ぶと、11〜15時台で2地点の合計が最も多い時間に地図が移動します。</p>}
      </div>
    </div>
    {undo && <footer>直前の地図操作を取り消す
      <button type="button" onClick={() => {
        undo(); setUndo(undefined); setAnswer(undefined); setActive(undefined);
      }}>元に戻す</button>
    </footer>}
  </section>;
}
