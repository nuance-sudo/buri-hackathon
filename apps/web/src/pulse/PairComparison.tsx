import { useMemo } from "react";
import type { Location } from "../../../../src/contracts/models.js";
import { ageLabels } from "../../../../src/passages/attributes.js";
import { ageSlots, small, status, type Attributes } from "./attributes.js";
import { WindowPicker, type AttributeProps } from "./AttributePanel.js";
import { difference, fmt, hourLabel, percent, rateLabel, signed, slotAt } from "./analysis.js";
import { PairChart } from "./PairChart.js";

export function AgePicker({ attributes: { age, setAge }, label }: {
  attributes: Attributes; label: string;
}) {
  return <label className="site-picker">{label}
    <select value={age ?? ""} onChange={event => setAge(event.target.value === "" ? null : Number(event.target.value))}>
      <option value="">全体</option>
      {ageLabels.map((name, i) => <option key={name} value={i}>{name}</option>)}
    </select>
  </label>;
}

export function PairComparison({ attributes, site, other, hour, chooseWindow, events }:
  AttributeProps & { attributes: Attributes; site: Location; other: Location; hour: number }) {
  const { date, end, age, report, otherReport, rows, otherRows } = attributes;
  const hourly = useMemo(() => {
    const slots = ageSlots([...(rows?.result?.items ?? []), ...(otherRows?.result?.items ?? [])], date, [site, other], age);
    return Array.from({ length: end - hour }, (_, i) => ({
      hour: hour + i, counts: [site, other].map(s => slotAt(slots, s, hour + i).value),
    }));
  }, [rows, otherRows, site, other, date, age, hour, end]);
  const controls = <div className="attr-controls pair-controls">
    <WindowPicker {...{ date, hour, end, chooseWindow, events }}>
      <AgePicker attributes={attributes} label="比較する年代" />
    </WindowPicker>
  </div>;
  if (!report || !otherReport) return <>{controls}
    <p role="status">{rows?.error || otherRows?.error ? "比較データを取得できませんでした。" : "2地点を集計中…"}</p>
  </>;
  const reports = [report, otherReport];
  const values = reports.map(r => age === null ? r.total : r.groups[age]);
  const flow = difference(values[0].count, values[1].count);
  const names = [site.displayName, other.displayName];
  return <>
    {controls}
    <p className="pair-period">{date} · {hourLabel(hour)}〜{hourLabel(end)} · {age === null ? "全体" : "推定" + ageLabels[age]}</p>
    <table className="pair-summary" aria-label="2地点の延べ通過件数">
      <thead><tr><th scope="col">延べ通過数</th>{names.map((name, i) => <th key={i} scope="col">{name}</th>)}</tr></thead>
      <tbody>
        <tr><th scope="row">当日</th>{values.map((m, i) => <td key={i}><strong>{fmt(m.count, "件")}</strong>
          {m.count === null && <small className="attr-warning">{status(reports[i].current)}</small>}
          {age !== null && reports[i].current.status === "zero" && <small>分母0件</small>}</td>)}</tr>
        <tr><th scope="row">普段の平均</th>{values.map((m, i) => <td key={i}>{fmt(m.mean, "件")}
          <small>有効 {age === null ? reports[i].validTotalDays : reports[i].validGroupDays}/4日</small></td>)}</tr>
        <tr><th scope="row">普段比</th>{values.map((m, i) => <td key={i}>{signed(m.delta, "件")}
          <small>{m.rate === null ? m.mean === 0 ? "基準0件" : "—" : signed(m.rate * 100, "%")}</small></td>)}</tr>
        {age !== null && <>
          <tr><th scope="row">構成比<small>普段との差</small></th>{reports.map((r, i) => <td key={i}>
            {percent(r.groups[age].share)}<small>{signed(r.groups[age].points, "pt")}</small></td>)}</tr>
          <tr><th scope="row">分類率<small>当日 / 普段</small></th>{reports.map((r, i) => <td key={i}>
            {percent(r.current.coverage)}<small>{percent(r.baselineCoverage)}</small></td>)}</tr>
        </>}
      </tbody>
    </table>
    <p className="comparison-delta">主地点 − 比較地点　差分 {signed(flow.delta, " 件")} · {values[1].count === 0 ? "比較地点0件" : rateLabel(flow)}</p>
    <PairChart names={names} rows={hourly} />
    {(values.some(m => small(m.count) || small(m.mean)) || hourly.some(r => r.counts.some(small))) &&
      <p className="attr-warning">少数の値（0超〜5件未満）を含みます。増減率は参考値です。</p>}
    <p className="subnote">地図は{hour}時台。普段は直近4週の同曜日・同時間帯の有効日平均です。天候や催事の違いは未調整です。
      {age !== null && "構成比は年代を分類できた通過数のうちの割合です。分類率は推定精度を示しません。"}</p>
  </>;
}
