import type { Group } from "../../../../src/passages/attributes.js";
import { fmt, percent, signed } from "./analysis.js";
import "./attribute-chart.css";

const roundedChange = (value: number, unit: string) => signed(Math.abs(value) < .05 ? 0 : value, unit);
const small = (value: number | null) => value !== null && value > 0 && value < 5;
const caution = (g: Group) => small(g.count) || small(g.mean);

export function AttributeChart({ groups, colors }: { groups: readonly Group[]; colors: readonly string[] }) {
  const max = Math.max(...groups.map(g => Math.max(g.share ?? 0, g.baselineShare ?? 0)));
  const scale = max <= .25 ? .25 : max <= .5 ? .5 : 1;
  const position = (value: number) => value * 100 / scale + "%";
  return <div className="attr-chart">
    <table aria-label="分類済みの内訳と普段からの変化">
      <thead><tr>
        <th scope="col">区分</th>
        <th scope="col">当日 / 普段</th>
        <th scope="col">件数差 / 増減率</th>
        <th scope="col">構成比 / 差</th>
      </tr></thead>
      <tbody>{groups.map((g, i) => {
        const missing = g.mean === null;
        const change = g.rate === null ? (missing ? "欠測" : "分母0") : roundedChange(g.rate * 100, "%");
        const points = g.points === null ? (missing ? "欠測" : "分母0") : roundedChange(g.points, "pt");
        return <tr key={g.label}>
          <th scope="row">
            <svg viewBox="0 0 16 16" aria-hidden="true" fill={colors[i]}>
              <circle cx="8" cy="4.5" r="2.75" />
              <path d="M3 13.75c0-2.65 2.24-4.5 5-4.5s5 1.85 5 4.5v.5H3v-.5Z" />
            </svg>{g.label}{caution(g) && <small>少数</small>}
          </th>
          <td>{fmt(g.count)}<small>{missing ? "欠測" : fmt(g.mean)}</small></td>
          <td className={g.delta ? g.delta > 0 ? "increase" : "decrease" : ""}>
            {missing ? "—" : signed(g.delta)}<small>{change}</small>
          </td>
          <td>{g.share === null ? "分母0" : percent(g.share)}<small>{points}</small>
            <span className="attr-bar" title={"普段の構成比 " + percent(g.baselineShare)}>
              {g.share !== null && <i style={{ width: position(g.share), background: colors[i] }} />}
              {g.baselineShare !== null && <b style={{ left: position(g.baselineShare) }} />}
            </span>
          </td>
        </tr>;
      })}</tbody>
    </table>
    <p className="subnote">棒は分類済みの構成比（最大{percent(scale)}）、白線は普段の構成比。差はポイント（pt）。</p>
    {groups.some(caution) && <p className="subnote">「少数」は当日または平均が0超〜5件未満。増減率は参考値です。</p>}
  </div>;
}
