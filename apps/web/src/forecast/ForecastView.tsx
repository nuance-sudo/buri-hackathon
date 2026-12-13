import { useState } from "react";
import { isIsoDate } from "../../../../src/contracts/dates.js";
import type { ForecastDay, ForecastResponse } from "../../../../src/contracts/forecast.js";
import type { ViewState } from "../App.js";
import { useApi } from "../api/client.js";
import { difference, fmt, percent, signed } from "../pulse/analysis.js";
import { BASEMAPS } from "../pulse/basemaps.js";
import type { Basemap } from "../pulse/basemaps.js";
import { PulseMap } from "../pulse/PulseMap.js";
import { Icon, Segment } from "../pulse/ui.js";
import { summarizeTramFeed } from "../tram/analysis.js";
import { commonScores } from "./analysis.js";
import { ForecastTimeline } from "./ForecastTimeline.js";
import "./forecast.css";

type Props = ViewState & {
  date: string | null; synthetic: boolean; reduced: boolean; basemap: Basemap;
  loading: boolean; locationError?: string;
};
const emptyFeed = summarizeTramFeed([]);
const emptyHours = Array<number | null>(24).fill(null);
const layers = [["predicted", "予測"], ["observed", "実測"], ["error", "予測 − 実測"]] as const;
const count = (value: number) => Math.round(value).toLocaleString("ja-JP");
const stamp = (time: string) => time.slice(5, 16).replace("-", "/").replace("T", " ");

function Scores({ day, days, model }: {day: ForecastDay; days: ForecastDay[]; model: string}) {
  const scores = commonScores(day);
  const history = days.flatMap(d => {
    const { rows, count } = commonScores(d);
    const row = rows.find(entry => entry.model.id === model);
    return count && row ? [{ ...row, day: d.day, count }] : [];
  });
  return <details className="forecast-scores">
    <summary>実測との照合 <span>{scores.count.toLocaleString("ja-JP")} 枠 <Icon name="chevron" /></span></summary>
    {scores.count ? <>
      <p>全地点の 5〜23 時台で、実測とすべての前日予測がそろった時間だけを比較します。</p>
      <table aria-label="モデル別精度"><thead><tr><th>モデル</th><th>MAE</th><th>WAPE</th></tr></thead>
        <tbody>{scores.rows.map(({ model: m, mae, wape }) => <tr key={m.id}>
          <th>{m.label}</th><td>{fmt(mae, " 人")}</td><td>{wape === null ? "未定義" : percent(wape)}</td>
        </tr>)}</tbody></table>
    </> : <p>{day.sites.some(s => s.observations) ? "比較できる共通の時間がありません。" : "実測未到着のため、精度はまだ算出できません。"}</p>}
    {history.length > 0 && <table aria-label="選択モデルの精度推移">
      <caption>選択モデルの推移</caption>
      <thead><tr><th>対象日</th><th>枠数</th><th>MAE</th><th>WAPE</th></tr></thead>
      <tbody>{history.map(row => <tr key={row.day}><th>{row.day.slice(5)}</th><td>{row.count}</td>
        <td>{fmt(row.mae, " 人")}</td><td>{row.wape === null ? "未定義" : percent(row.wape)}</td></tr>)}</tbody>
    </table>}
    <p>MAE は平均のずれ、WAPE は絶対誤差の合計を実測合計で割った割合です。実測合計が 0 なら未定義です。</p>
  </details>;
}

export function ForecastView(props: Props) {
  const forecast = useApi<ForecastResponse>("forecast");
  const days = forecast?.result?.days ?? [];
  const error = forecast?.error || props.locationError;
  return <>
    <header className="topbar">{props.navigation}
      <div className="header-actions"><span className="classification"><i />{props.synthetic ? "合成データ" : "ローカル"}</span></div>
    </header>
    {error || props.loading || !days.length || !props.sites.length
      ? <main className="forecast-empty">
        <Icon name="trend" /><h1>人流予測</h1>
        {error ? <p role="alert">データの読み込みに失敗しました。{error}</p>
          : !forecast || props.loading ? <p role="status">予測を読み込んでいます…</p>
          : <p role="status">{!days.length ? "予測未発行 · この環境で表示できる予測はありません。" : "地点情報がありません。"}</p>}
        <p>観測した人流と路面電車は「PULSE · TRAM」で確認できます。</p>
      </main>
      : <Published {...props} days={days} />}
  </>;
}

function Published({ days, sites, primaryId, setPrimary, date, basemap, setMapChoice, synthetic, reduced, hour, setHour }:
  Props & {days: ForecastDay[]}) {
  const [target, setTarget] = useState(date);
  const [method, setMethod] = useState("latest");
  const [layer, setLayer] = useState<typeof layers[number][0]>("predicted");
  const [tilted, setTilted] = useState(false);
  const newest = days.reduce((a, b) => a.day > b.day ? a : b);
  const day = isIsoDate(target) ? days.find(d => d.day === target) : newest;
  if (!day) return <main className="forecast-empty">
    <h1>{target} · 予測未発行</h1>
    <button type="button" onClick={() => setTarget(newest.day)}>{newest.day} の予測を開く</button>
  </main>;
  const model = day.models.find(m => m.id === method) ?? day.models.find(m => m.id === "latest")!;
  const rows = new Map(day.sites.map(row => [row.locationId, row]));
  const selected = sites.find(s => s.locationId === (primaryId || "07")) ?? sites[0];
  const row = rows.get(selected.locationId);
  const series = row?.predictions[model.id] ?? emptyHours;
  const prediction = series[hour];
  const observation = row?.observations?.[hour] ?? null;
  const { delta } = difference(prediction, observation);
  const hasActual = day.sites.some(s => s.observations !== null);
  const samples = sites.map(site => {
    const entry = rows.get(site.locationId);
    const predicted = entry?.predictions[model.id]?.[hour] ?? null;
    const actual = entry?.observations?.[hour] ?? null;
    return { site, value: layer === "observed" ? actual : predicted, change: difference(predicted, actual) };
  });
  const maxValue = Math.max(1, ...samples.map(sample => sample.value ?? 0));
  const available = samples.filter(s => (layer === "error" ? s.change.delta : s.value) !== null).length;
  const modelMax = Math.max(1, ...day.models.map(m => row?.predictions[m.id]?.[hour] ?? 0));
  const mapKind = layer === "predicted" ? "予測" : layer === "observed" ? "実測" : "予測差";
  const base = BASEMAPS[basemap];
  const issuedLabel = day.publishedAs === "outlook" ? "雨・雪・行事を考慮"
    : day.publishedAs === "weather" ? "降水・行事を考慮"
    : day.publishedAs === "chronos_event" ? "前年行事を考慮" : "初回版";
  const primaryName = day.primary === "chronos_base" ? "Base" : "Mini";
  const label = model.id === "latest" ? "発行版 · " + primaryName : model.label;
  if (!day.sites.some(s => sites.some(site => site.locationId === s.locationId))) {
    return <main className="forecast-empty"><p role="alert">予測と地図で一致する地点がありません。</p></main>;
  }
  return <main className="forecast-layout" data-layer={layer}>
    <aside className="forecast-panel" aria-label="人流予測の設定と結果">
      <section className="forecast-setup">
        <div className="forecast-row"><h1>人流予測</h1><span>{synthetic ? "合成データ" : "事前発行"} · JST</span></div>
        <label>対象日<select aria-label="予測対象日" value={day.day} onChange={e => {
          setTarget(e.target.value); setMethod("latest"); setLayer("predicted");
        }}>{days.map(d => <option key={d.day} value={d.day}>{d.day}</option>)}</select></label>
        <Segment label="予測地図の表示" value={layer} choose={setLayer} options={layers} />
      </section>
      <section className="forecast-reading">
        <select aria-label="予測地点" value={selected.locationId} onChange={e => setPrimary(e.target.value)}>
          {sites.map(s => <option key={s.locationId} value={s.locationId}>{s.displayName}</option>)}
        </select>
        <div className="forecast-row"><b>{hour}時台の予測</b><span>{model.id === "latest" ? issuedLabel : model.label}</span></div>
        <div className="forecast-count">{prediction == null ? <b>予測なし</b> : <><strong>{count(prediction)}</strong> 人</>}</div>
        <div className="forecast-pair"><div>実測<b>{!row?.observations ? "未到着" : observation == null ? "欠測" : fmt(observation," 人")}</b></div>
          <div>予測 − 実測<b>{delta === null ? "算出不可" : signed(delta, " 人")}</b></div></div>
      </section>
      <section className="forecast-models">
        <div className="forecast-row"><h2>モデル比較</h2><span>人数 / 時</span></div>
        <div role="group" aria-label="予測モデル">
        {day.models.map(m => {
          const value = row?.predictions[m.id]?.[hour];
          return <button key={m.id} type="button" aria-pressed={model.id === m.id} onClick={() => setMethod(m.id)}>
            <span>{m.id === "latest" ? "発行版 · " + primaryName :
              m.id === "chronos_base" && day.primary !== m.id ? "Base（比較用）" : m.label}</span>
            <i><i style={{ width: (value ?? 0) / modelMax * 100 + "%" }} /></i>
            <b>{value == null ? "—" : count(value)}</b>
          </button>;
        })}
        </div>
        <p><time dateTime={model.issuedAt}>{stamp(model.issuedAt)} 発行</time> · {model.label}</p>
        {day.comparisonUnavailable && <p role="status">比較用の Base を検証できなかったため、表示から除外しました。</p>}
      </section>
      <Scores day={day} days={days} model={model.id} />
      <details className="forecast-sources"><summary>出典・モデル版 <Icon name="chevron" /></summary>
        <p>モデル版　{model.version}</p><p>前日発行版の基準　Chronos-3 {primaryName}</p>
        <p>{synthetic ? "動作確認用の合成値です。" : <>人流は<a href="https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html" target="_blank" rel="noreferrer">富山市 AI カメラ人流データ</a>の延べ通過数。気象補正は気象庁・Open-Meteo の予報等を加工（<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>）。地点は参照座標です。</>}</p>
        <p>{base.url ? <a href={base.url} target="_blank" rel="noreferrer">{base.source}</a> : base.source}</p>
        <p>予測人数は整数に丸めて表示し、誤差は丸める前の値から算出します。過去検証の結果は含みません。</p>
      </details>
    </aside>
    <section className="forecast-map" aria-label="予測と実測の地図">
      <div className="forecast-map-title">
        <h2>{day.day}　{hour}時台 <span>{mapKind}</span></h2>
        {layer !== "observed" && <strong>{label}</strong>}
        <span>{layer !== "predicted" && !hasActual ? "実測未到着" : `${available} / ${sites.length} 地点`}</span>
        <Segment label="地図の視点" options={[[0, "2D"], [1, "2.5D"]]} value={tilted ? 1 : 0} choose={n => setTilted(n === 1)} />
      </div>
      <PulseMap sites={sites} samples={samples} mode={layer === "error" ? "difference" : "pulse"}
        readingKind={mapKind} primary={selected} tilted={tilted} reduced={reduced} maxValue={maxValue}
        basemap={basemap} setBasemap={setMapChoice} selectSite={setPrimary} synthetic={synthetic}
        tram={{ show: false, mode: "density", stops: [], date: day.day, hour, feed: emptyFeed, accessRadius: 250 }} />
      <div className="forecast-key">
        {layer !== "predicted" && !hasActual ? "実測未到着 · 観測日の翌日以降に照合" : layer === "error"
          ? <>過小予測<i className="diverging" />過大予測 <span>予測 − 実測</span></>
          : <>0<i />{count(maxValue)} 人 <span>{layer === "predicted" ? "破線＝予測" : "実線＝実測"} · 灰色＝データなし</span></>}
      </div>
    </section>
    <ForecastTimeline name={selected.displayName} predictions={series} observations={row?.observations ?? null}
      hour={hour} onHour={setHour} />
  </main>;
}
