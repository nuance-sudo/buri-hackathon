import "./pair-chart.css";

export function PairChart({
  names,
  rows,
}: {
  names: readonly string[];
  rows: readonly { hour: number; counts: readonly (number | null)[] }[];
}) {
  const max = rows.reduce((m, r) => Math.max(m, r.counts[0] ?? 0, r.counts[1] ?? 0), 0);
  return (
    <div className="pair-chart">
      <div className="pair-chart-meta"><span>時間別の通過件数（件）</span><span>— は算出不可</span></div>
      <table>
        <thead>
          <tr>
            <th scope="col">時刻</th>
            <th scope="col">{names[0] ?? ""}</th>
            <th scope="col">{names[1] ?? ""}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.hour}>
              <th scope="row">{r.hour}時台</th>
              {[0, 1].map((i) => {
                const v = r.counts[i] ?? null;
                const w = v != null && v > 0 && max > 0 ? `${(v / max) * 100}%` : "";
                return (
                  <td key={i}>
                    <span className={v == null ? "pair-chart-cell is-null" : "pair-chart-cell"}>
                      <span className="pair-chart-num">{v == null ? "—" : v.toLocaleString("ja-JP")}</span>
                      <span className="pair-chart-track" aria-hidden="true">
                        {w && <span className="pair-chart-bar" style={{ width: w }} />}
                      </span>
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
