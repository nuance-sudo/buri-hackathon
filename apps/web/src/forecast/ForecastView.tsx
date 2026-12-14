import type { ForecastDay } from "../../../../src/contracts/forecast.js";
import type { Location } from "../../../../src/contracts/models.js";
import { difference, fmt, percent, signed } from "../pulse/analysis.js";
import { BASEMAPS } from "../pulse/basemaps.js";
import type { Basemap } from "../pulse/basemaps.js";
import { Icon, Segment } from "../pulse/ui.js";
import { dailyScoreHistory, forecastModelName, forecastModelShortName, isBacktestDay } from "./analysis.js";
import "./forecast.css";

const layers = [["predicted", "予測"], ["observed", "実測"], ["error", "予測 − 実測"]] as const;
export type ForecastLayer = typeof layers[number][0];

type ForecastSelection = {
  day: ForecastDay;
  hour: number;
  model: ForecastDay["models"][number];
  layer: ForecastLayer;
};

type ForecastPanelProps = ForecastSelection & {
  days: ForecastDay[];
  sites: readonly Location[];
  selected: Location;
  setLayer: (layer: ForecastLayer) => void;
  setPrimary: (id: string) => void;
  synthetic: boolean;
  basemap: Basemap;
};

const count = (value: number) => Math.round(value).toLocaleString("ja-JP");
const stamp = (time: string) => time.slice(5, 16).replace("-", "/").replace("T", " ");
const fullStamp = (time: string) => time.slice(0, 16).replace(/-/g, "/").replace("T", " ");

function Scores({ day, days }: { day: ForecastDay; days: ForecastDay[] }) {
  const backtest = isBacktestDay(day);
  const history = dailyScoreHistory(day, days);
  const matchedSlots = history.find(result => result.day === day.day)?.count ?? 0;
  return <details className="forecast-scores">
    <summary>{backtest ? "実測との照合（過去検証）" : "実測との照合"} <span>{count(matchedSlots)} 枠 <Icon name="chevron" /></span></summary>
    {matchedSlots ? <p>{backtest
      ? "全地点の 5〜23 時台で、過去検証の再計算値と実測がそろった時間を照合します。"
      : "全地点の 5〜23 時台で、前日発行の予測と実測がそろった時間を照合します。"}</p>
      : <p>{day.sites.some(site => site.observations !== null) ? "照合台帳で一致する時間がありません。"
        : "実測未到着のため、精度はまだ算出できません。"}</p>}
    {history.length > 0 && <>
      <table aria-label={backtest ? "過去検証の日別精度" : "日別の予測精度"}>
        <thead><tr><th>対象日</th><th>モデル</th><th>枠数</th><th>MAE</th><th>WAPE</th></tr></thead>
        <tbody>{history.map(row => <tr key={row.day}>
          <th scope="row"><time dateTime={row.day}>{row.day.slice(5)}</time></th>
          <td title={forecastModelName(row.primary)}>{forecastModelShortName(row.primary)}</td>
          <td>{row.count}</td><td>{fmt(row.mae, " 人")}</td>
          <td>{row.wape === null ? "未定義" : percent(row.wape)}</td>
        </tr>)}</tbody>
      </table>
      <p>MAE は平均のずれ、WAPE は絶対誤差の合計を実測合計で割った割合です。実測合計が 0 なら未定義です。</p>
    </>}
  </details>;
}

export function ForecastPanel({ day, days, sites, selected, hour, model, layer, setLayer, setPrimary,
  synthetic, basemap }: ForecastPanelProps) {
  const backtest = !synthetic && isBacktestDay(day);
  const modelName = forecastModelName(day.primary);
  const row = day.sites.find(site => site.locationId === selected.locationId);
  const prediction = row?.predictions[model.id]?.[hour] ?? null;
  const observation = row?.observations?.[hour] ?? null;
  const { delta } = difference(prediction, observation);
  const base = BASEMAPS[basemap];
  const issuedLabel = backtest ? "過去検証（気象補正なし）"
    : day.publishedAs === "outlook" ? "雨・雪・行事を考慮"
    : day.publishedAs === "weather" ? "降水・行事を考慮"
    : day.publishedAs === "chronos_event" ? "前年行事を考慮" : "初回版";
  const hasWeatherAdjustment = !backtest && (day.publishedAs === "outlook" || day.publishedAs === "weather");
  return <section className="forecast-panel" data-layer={layer} aria-label="人流予測の設定と結果">
    <div className="forecast-row"><h2>人流予測</h2>
      <span>{synthetic ? "合成データ" : backtest ? "過去検証" : "事前発行"} · JST</span>
    </div>
    <Segment label="予測地図の表示" value={layer} choose={setLayer} options={layers} />
    <div className="forecast-reading">
      <select aria-label="予測地点" value={selected.locationId} onChange={event => setPrimary(event.target.value)}>
        {sites.map(site => <option key={site.locationId} value={site.locationId}>{site.displayName}</option>)}
      </select>
      <div className="forecast-row"><b>{hour}時台の予測</b><span>{issuedLabel}</span></div>
      <div className="forecast-count">{prediction === null ? <b>予測なし</b> : <><strong>{count(prediction)}</strong> 人</>}</div>
      <div className="forecast-pair">
        <div>実測<b>{!row?.observations ? "未到着" : observation === null ? "欠測" : fmt(observation, " 人")}</b></div>
        <div>予測 − 実測<b>{delta === null ? "算出不可" : signed(delta, " 人")}</b></div>
      </div>
    </div>
    {backtest && <p className="forecast-backtest-note" role="note">
      対象日の2日前までの28日分の通過数を使い、<time dateTime={model.issuedAt}>{fullStamp(model.issuedAt)} JST</time> に再計算しました。
    </p>}
    <Scores day={day} days={days} />
    <details className="forecast-sources">
      <summary>出典・モデル版 <Icon name="chevron" /></summary>
      <p>{modelName} · {issuedLabel}</p>
      <p>{backtest
        ? "後日取得した人流データには、対象日以降の訂正が含まれる場合があります。前日発行の予測精度には含めません。"
        : "CPU で動く軽量モデルで、翌日 24 時間の通行量を予測します。"}</p>
      <p>{backtest ? "再計算時刻" : "発行時刻"}　<time dateTime={model.issuedAt}>{backtest ? fullStamp(model.issuedAt) : stamp(model.issuedAt)} JST</time></p>
      <p>モデル版　{model.version}</p>
      <p>{synthetic ? "動作確認用の合成値です。" : <>人流は<a href="https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html" target="_blank" rel="noreferrer">富山市 AI カメラ人流データ</a>の延べ通過数。{hasWeatherAdjustment && <>気象補正は気象庁・Open-Meteo の予報等を加工（<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>）。</>}地点は参照座標です。</>}</p>
      <p>{base.url ? <a href={base.url} target="_blank" rel="noreferrer">{base.source}</a> : base.source}</p>
      <p>予測人数は整数に丸めて表示し、誤差は丸める前の値から算出します。{!backtest && "過去検証の結果は含みません。"}</p>
    </details>
  </section>;
}

export function ForecastMapTitle({ day, hour, model, layer, available, total }:
  ForecastSelection & { available: number; total: number }) {
  const backtest = isBacktestDay(day);
  const modelName = forecastModelName(day.primary);
  const hasActual = day.sites.some(site => site.observations !== null);
  const mapKind = layer === "predicted" ? "予測" : layer === "observed" ? "実測" : "予測差";
  return <div className="forecast-map-title">
    <h2><time dateTime={day.day}>{day.day}</time>　{hour}時台 <span>{mapKind}</span></h2>
    {layer !== "observed" && <strong title={backtest ? `${model.version} / 再計算 ${fullStamp(model.issuedAt)} JST` : model.version}>
      {modelName} · {backtest ? "過去検証" : "CPU 推論"}
    </strong>}
    <span>{layer !== "predicted" && !hasActual ? "実測未到着" : `${available} / ${total} 地点`}</span>
  </div>;
}
