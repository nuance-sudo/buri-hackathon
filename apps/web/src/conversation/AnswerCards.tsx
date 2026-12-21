import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { clarificationChoices, readPercentage, type PendingChoice, type Resolution } from "./answer-controls.js";
import type { ProportionParameters } from "../../../../src/conversation/proportion.js";

function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
  if (!step || !(event.target instanceof HTMLButtonElement)) return;
  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")];
  const next = buttons[(buttons.indexOf(event.target) + step + buttons.length) % buttons.length];
  event.preventDefault();
  next?.focus();
}

interface Proportion {
  ratio: number;
  unit: "件" | "件/時";
  parameters: ProportionParameters;
  rows: { name: string; base: number | null; value: number | null }[];
}

export function ProportionCard({ result, onChange }: { result: Proportion; onChange: (ratio: number) => void }) {
  const [input, setInput] = useState(String(result.ratio));
  const hint = useId();
  const invalid = readPercentage(input) === null;
  return <div className="msg-widget lp-card ratio-card" data-kind="proportion">
    <label>割合（%）
      <input type="text" inputMode="decimal" value={input}
        aria-describedby={hint} aria-invalid={invalid}
        onChange={event => {
          const text = event.currentTarget.value;
          setInput(text);
          const ratio = readPercentage(text);
          if (ratio !== null && ratio !== result.ratio) onChange(ratio);
        }} />
    </label>
    <div id={hint}>
      {invalid && <div role="alert">0〜100の数値を入力してください。前の試算を表示しています。</div>}
      <output aria-live="polite" aria-atomic="true">
        {result.rows.map(row => <span key={row.name}>
          {row.name}　{row.base == null || row.value == null ? "欠測" :
            row.base.toLocaleString("ja-JP") + result.unit + " × " + result.ratio.toLocaleString("ja-JP") + "% " +
            (result.parameters.rounding === "ceil" ? "→ 切り上げ " : "＝ ") +
            row.value.toLocaleString("ja-JP") +
            (result.parameters.outputUnit === "件" ? result.unit : result.parameters.outputUnit)}
        </span>)}
      </output>
    </div>
  </div>;
}

export function ClarificationCard({ request, onChoose, onCancel }: {
  request: PendingChoice; onChoose: (token: Resolution) => void; onCancel: () => void;
}) {
  const choices = clarificationChoices(request);
  const [selected, setSelected] = useState("");
  const start = request.clarify === "start";
  const time = start || request.clarify === "end" || (request.clarify === "hour" && choices.length > 2);
  return <div className="msg-widget lp-card" data-kind="clarification">
    {time && choices.length > 0
      ? <form className="lp-options" onSubmit={event => {
          event.preventDefault();
          const match = choices.find(([value]) => String(value) === selected);
          if (match) onChoose(match[0]);
        }}>
          <select aria-label={start ? "開始時台" : request.clarify === "end" ? "終了時台" : "対象時台"}
            required value={selected} onChange={e => setSelected(e.currentTarget.value)}>
            <option disabled value="">時刻を選ぶ</option>
            {choices.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <button type="submit" disabled={!selected}>
            {start ? "この時刻から" : request.clarify === "end" ? "この時刻まで" : "この時刻を使う"}
          </button>
        </form>
      : <div className="lp-options" onKeyDown={moveFocus}>
          {choices.map(([value, label]) =>
            <button type="button" key={value} onClick={() => onChoose(value)}>{label}</button>)}
        </div>}
    {!choices.length && <small>メッセージ欄に条件を入力してください。</small>}
    <button type="button" className="msg-cancel" onClick={onCancel}>キャンセル</button>
  </div>;
}

type Basis = "event" | "usual";
type Metric = "sum" | "mean";

export function CompareControls({ basis, metric, onBasis, onMetric }: {
  basis?: Basis; metric?: Metric; onBasis: (basis: Basis) => void; onMetric: (metric: Metric) => void;
}) {
  return <div className="compare-controls">
    {basis && <div className="lp-options" role="group" aria-label="比較基準" onKeyDown={moveFocus}>
      <button type="button" data-adjust="event" aria-pressed={basis === "event"}
        onClick={() => onBasis("event")}>前週</button>
      <button type="button" data-adjust="usual" aria-pressed={basis === "usual"}
        onClick={() => onBasis("usual")}>普段（4週）</button>
    </div>}
    {metric && <div className="lp-options" role="group" aria-label="集計単位" onKeyDown={moveFocus}>
      <button type="button" data-adjust="sum" aria-pressed={metric === "sum"}
        onClick={() => onMetric("sum")}>合計</button>
      <button type="button" data-adjust="mean" aria-pressed={metric === "mean"}
        onClick={() => onMetric("mean")}>1時間あたり</button>
    </div>}
  </div>;
}

// Both projections read the same rows. Switching presentation has no map,
// network or model side effects. A cell is a specific (site, hour) selection.
export function SeriesTable({ labels, hours, series, onPoint, graph, format, onFormat }: {
  format?: "table" | "chart"; onFormat: (format: "table" | "chart") => void;
  labels: string[]; hours: number[]; series: (number | null)[][];
  onPoint: (index: number, hour: number) => void;
  graph: (target: number | null) => ReactNode;
}) {
  const table = format === "table";
  const [target, setTarget] = useState<number | null>(null);
  return <div className="series-display">
    <div className="lp-options" role="group" aria-label="時間別の表示形式" onKeyDown={moveFocus}>
      <button type="button" aria-pressed={!table} onClick={() => onFormat("chart")}>グラフ</button>
      <button type="button" aria-pressed={table} onClick={() => onFormat("table")}>表</button>
    </div>
    {table
      ? <div className="reply-grid series-table">
          <table aria-label="時間別の延べ通過数">
            <thead><tr><th scope="col">時台</th>{labels.map(s => <th key={s} scope="col">{s}</th>)}</tr></thead>
            <tbody>{hours.map((hour, j) => <tr key={hour}>
              <th scope="row">{hour}時台</th>
              {series.map((row, i) => <td key={labels[i]}>
                <button type="button" onClick={() => onPoint(i, hour)}
                  aria-label={labels[i] + "の" + hour + "時台を選択"}
                  aria-description={row[j] == null ? "欠測" : row[j].toLocaleString("ja-JP") + "件"}>
                  {row[j] == null ? "欠測" : row[j].toLocaleString("ja-JP") + "件"}
                </button>
              </td>)}
            </tr>)}</tbody>
          </table>
        </div>
      : <>
          {labels.length > 1 && <>
            <div className="lp-hint">地図に反映する地点を選び、グラフの時刻を押してください。</div>
            <div className="lp-options" role="group" aria-label="グラフで選ぶ地点" onKeyDown={moveFocus}>
              <button type="button" aria-pressed={target == null} onClick={() => setTarget(null)}>両地点</button>
              {labels.map((s, i) => <button type="button" aria-pressed={target === i} key={s}
                onClick={() => setTarget(i)}>{s}</button>)}
            </div>
          </>}
          {graph(target)}
        </>}
  </div>;
}
