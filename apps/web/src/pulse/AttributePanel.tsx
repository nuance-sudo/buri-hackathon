import { firstObservationHour } from "../../../../src/conversation/time.js";
import type { ReactNode } from "react";
import type { Location } from "../../../../src/contracts/models.js";
import type { Dimension } from "../../../../src/passages/attributes.js";
import { VERSION_CHANGED } from "../api/client.js";
import type { DayEventEntry } from "./Calendar.js";
import { status, type Attributes } from "./attributes.js";
import { AttributeChart } from "./AttributeChart.js";
import { fmt, hourLabel, percent, signed } from "./analysis.js";
import { Segment } from "./ui.js";
import "./attributes.css";

export interface AttributeProps {
  attributes?: Attributes;
  colored: boolean;
  events: readonly DayEventEntry[];
  chooseWindow: (start: number, end: number) => void;
}

const hours = Array.from({ length: 24 }, (_, i) => i);
function eventHours(start: string | null, end: string | null) {
  if (!start || !end || ![start, end].every(t => /^\d\d:00(:00)?$/.test(t))) return;
  const from = Number(start.slice(0, 2)), to = Number(end.slice(0, 2));
  if (from < to && to <= 24) return { from, to };
}

export function WindowPicker({ date, hour, end, chooseWindow, events, children }:
  Pick<AttributeProps, "chooseWindow" | "events"> & { date: string; hour: number; end: number; children: ReactNode }) {
  const first = firstObservationHour(date);
  return <>
    <div className="attr-pickers">
      {children}
      <label className="site-picker">開始 JST<select value={hour} onChange={e => {
        const start = Number(e.target.value);
        chooseWindow(start, Math.min(24, start + end - hour));
      }}>{hours.slice(first).map(h => <option key={h} value={h}>{hourLabel(h)}</option>)}</select></label>
      <label className="site-picker">終了 JST<select value={end} onChange={e => chooseWindow(hour, Number(e.target.value))}>
        {hours.slice(hour).map(h => <option key={h} value={h + 1}>{hourLabel(h + 1)}</option>)}
      </select></label>
    </div>
    {events.map(({ event, session }, index) => {
      const range = eventHours(session.comparisonWindowStartJst, session.comparisonWindowEndJst);
      return range && range.from >= first && <button type="button" key={index} aria-pressed={hour === range.from && end === range.to}
        onClick={() => chooseWindow(range.from, range.to)}>
        催事の比較枠 {range.from}〜{range.to}時 · {event.eventName}</button>;
    })}
    {end > hour + 1 && <button type="button" onClick={() => chooseWindow(hour, hour + 1)}>地図の{hour}時台だけに戻す</button>}
  </>;
}

function Results({ attributes, site, hour, colored }: {
  attributes: Attributes; site: Location; hour: number; colored: boolean;
}) {
  const { report, rows, colors, dimension, end } = attributes;
  if (!report) return <p role="status">{rows?.error === VERSION_CHANGED ? VERSION_CHANGED :
    rows?.error ? "通行者の集計を取得できませんでした。" : "通行者を集計中…"}</p>;
  const { current, days, total, groups, validGroupDays, validTotalDays, baselineCoverage } = report;
  const axis = dimension === "age" ? "年代" : "性別";
  const change = total.delta === null ? "比較不可" :
    signed(total.delta, "件") + " · " + (total.mean === 0 ? "基準0件" : signed(total.rate! * 100, "%"));
  const details = days.map(day => day.date + " " + status(day) + "（" + fmt(day.total, "件") + "）").join("、");
  const memo = [
    "次回の案内係の配置を考えたい。件数と構成比の変化を分け、追加で調べる時間帯や比較地点を提案してください。",
    site.displayName + "（" + site.locationId + "） " + current.date + " " + hourLabel(hour) + "〜" + hourLabel(end) + " JST",
    "延べ通過数 " + fmt(total.count, "件") + "、直近4週の同曜日・同時間帯平均 " + fmt(total.mean, "件") + "（有効" + validTotalDays + "日）",
    "推定" + axis + "の分類率 " + percent(current.coverage) + "、基準 " + percent(baselineCoverage) + "（有効" + validGroupDays + "日）",
    details, "区分、当日件数、基準平均、分類済み中の構成比、基準構成比",
    ...groups.map(g => [g.label, fmt(g.count), fmt(g.mean), percent(g.share), percent(g.baselineShare)].join("、")),
    "— は算出不可。5件未満の値や分類率の違いに注意。天候・併催は未調整。因果関係、交差属性、個人の経路は推定しないでください。",
    ...Array.from(new Set(rows?.result?.provenance.map(p => p.sourceName + " " + p.datasetVersion))),
  ].join("\n");
  return <>
    <section className="context-card attr-report" aria-label="普段との比較">
      <header><h3>延べ通過数</h3><small>普段 ＝ 直近4週の同曜日・同時間帯</small></header>
      <div className="attr-totals">
        <div>当日<strong>{fmt(total.count, "件")}</strong></div>
        <div>普段（{validTotalDays}/4日）<b>{fmt(total.mean, "件")}</b></div>
        <div>増減<b>{change}</b></div>
      </div>
      {current.status !== "ok" && <p className="attr-warning" role="status">{status(current)}
        {current.status === "zero" && " · 分母が0のため構成比・分類率なし"}
        {current.status === "unsupported" && " · ほかの観測地点を選んでください"}
        {current.status === "unclassified" && " · 区分別の比較はできません"}</p>}
      {current.classified !== null && <>
        <p className="attr-coverage">{axis}の分類率 <b>{percent(current.coverage)}</b>
          {" · "}分類済み {fmt(current.classified)}件 / 未分類 {fmt(current.total! - current.classified)}件</p>
        <p className="subnote">普段の分類率 {percent(baselineCoverage)}（{validGroupDays}/4日有効）
          {validGroupDays === 0 && " · 比較できる属性データがありません"}</p>
      </>}
      {current.counts && <AttributeChart groups={groups} colors={colors} />}
      {colored && <p className="subnote">3Dの歩行者は選択地点の比率を服の色で近似。灰色は未分類・他地点。実際の個人や経路は示しません。</p>}
      <p className="subnote">カメラによる推定。分類率は通過数のうち分類できた割合で、推定精度は不明です。天候や併催の違いがあり、催事の効果は断定できません。</p>
      <details><summary>基準日と計測状況</summary><p>{details}</p>
        <p>欠測を含む日は該当指標から除外します。構成比は分類済みの合計を分母とします。</p></details>
      {current.counts && <details><summary>エージェント用の分析メモ</summary>
        <p>選択中の条件と集計値をコピーできます。自動送信されません。</p>
        <textarea readOnly aria-label="分析メモ" rows={7} value={memo} onFocus={event => event.target.select()} />
      </details>}
    </section>
  </>;
}

export function AttributePanel({ attributes, site, hour, chooseWindow, colored, events, children }:
  AttributeProps & { site: Location; hour: number; children: ReactNode }) {
  if (!attributes) return <p className="context-empty">「日付実測」で比較したい日を選んでください。</p>;
  const { date, dimension, setDimension, end } = attributes;
  return <>
    <section className="context-card attr-controls">
      <header><h3>{date} · 実測</h3>
        <Segment<Dimension> label="推定属性" value={dimension} choose={setDimension} options={[["age", "年代"], ["sex", "性別"]]} />
      </header>
      <WindowPicker {...{ date, hour, end, chooseWindow, events }}>{children}</WindowPicker>
      {attributes.age !== null && <p className="subnote">この内訳は全体が対象です。地図の年代で絞った件数は「2 地点比較」で確認できます。</p>}
    </section>
    <Results attributes={attributes} site={site} hour={hour} colored={colored} />
  </>;
}
