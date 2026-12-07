import type { ReactNode } from "react";
import type {
  AnalyticsResult, Location, LocationContextItem, PedestrianCount, Provenance,
} from "../../../../src/contracts/models.js";
import { areaName, compareLocations, fmt, observationLabel, percent, rateLabel, signed, slotAt, sourceLines, waveform } from "./analysis.js";
import type { Sample } from "./PulseMap.js";
import { BASEMAPS } from "./basemaps.js";
import type { Basemap } from "./basemaps.js";
import { Icon, Segment } from "./ui.js";

export type Tab = "context" | "compare" | "details" | "sources";
const tabs: readonly [Tab, string][] = [
  ["context", "都市プロファイル"], ["compare", "2 地点比較"], ["details", "明細表"], ["sources", "出典・注記"],
];
type Slot = ReturnType<typeof slotAt>;

function Card({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return <section className="context-card"><header><h3>{title}</h3>{note && <small>{note}</small>}</header>{children}</section>;
}

function Meter({ value, color }: { value: number; color?: string }) {
  return <span className="meter" aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%`, background: color }} /></span>;
}

const field = (label: string, value: ReactNode) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>;

const unavailable = "このスナップショットには準静的都市特徴量が含まれていません";

function Profile({ site, contexts, samples, radius, hour, available }: {
  site: Location; contexts: readonly LocationContextItem[]; samples: readonly Sample[];
  radius: number; hour: number; available: boolean;
}) {
  const context = contexts.find((item) => item.locationId === site.locationId);
  if (!context) return <p className="context-empty">{available ? "この地点の準静的都市特徴量はありません。" : unavailable}</p>;
  const { mesh, urban, populationSeries } = context;
  const observed = (id: string) => samples.find(({ site }) => site.locationId === id)?.value ?? null;
  const sites = samples.map((sample) => sample.site.locationId);
  const getContext = (id: string) => contexts.find((item) => item.locationId === id);
  const positions = [
    [`通行量（${hour}時）`, (id: string) => observed(id), " 人", "#69def0"],
    ["周辺人口（R7）", (id: string) => getContext(id)?.mesh?.populationWeightedSum, " 人", "#79e3c9"],
    ["Overture POI", (id: string) => getContext(id)?.urban?.poiTotalCount, " 件", "#ffc786"],
    ["歩行者系道路", (id: string) => {
      const value = getContext(id)?.urban?.roadPedestrianRatio;
      return value == null ? null : value * 100;
    }, "%", "#8caef9"],
  ] as const;
  const population = [2021, 2022, 2023, 2024, 2025].map((year) =>
    populationSeries.find((row) => row.statReferenceDate.startsWith(String(year)))?.populationWeightedSum ?? null);
  const present = population.filter((value) => value !== null);
  const min = Math.min(...present);
  const max = Math.max(...present);
  const y = (value: number) => 35 - ((value - min) / Math.max(1, max - min)) * 27;
  const hourly: (number | null)[] = urban?.censusNearestHourlyJson ? JSON.parse(urban.censusNearestHourlyJson).slice(7, 19) : [];
  const peak = Math.max(1, ...hourly.map((value) => value ?? 0));
  const observationStatus = {
    r3_local_observed: "区間内実測", r3_observed_elsewhere: "別区間転用", not_r3_observed: "推定・非観測",
  } as const;
  const categories = urban ? [
    ["飲食", urban.poiFoodDrinkCount, "#6bd8c4"], ["小売", urban.poiRetailCount, "#8ebafa"],
    ["公共文化", urban.poiPublicCultureCount, "#e0b483"],
    ["その他", Math.max(0, urban.poiTotalCount - urban.poiFoodDrinkCount - urban.poiRetailCount - urban.poiPublicCultureCount), "#728993"],
  ] as const : [];

  return <>
    <Card title={`${sites.length} 地点内の相対ポジション`} note="各指標の最小〜最大">
      {positions.map(([label, get, unit, color]) => {
        const value = get(site.locationId);
        const values = sites.map(get).filter((v): v is number => v != null);
        const low = Math.min(...values);
        const high = Math.max(...values);
        const position = value == null ? 0 : high === low ? 1 : (value - low) / (high - low);
        return <div className="position-row" key={label}><span>{label}</span><Meter value={position} color={color} />
          <b>{value == null && label.startsWith("通行量") ? "未計測" : fmt(value, unit)}</b></div>;
      })}
    </Card>
    {mesh && <Card title="居住の厚みと 5 年推移" note={`MESH＋ · ${radius}m 面積按分`}>
      <div className="context-kpis"><div>
        <small>R7 按分人口</small><strong>{fmt(mesh.populationWeightedSum, " 人")}</strong>
        <span>人口密度 {fmt(mesh.populationDensityPerKm2, " 人/km²")}</span>
        <span>被覆率 {percent(mesh.coverageRatio)}（有効 {mesh.validMeshCount} / 交差 {mesh.intersectingMeshCount}・欠測 {mesh.missingMeshCount}）</span>
        <Meter value={mesh.coverageRatio} />
      </div><div>
        <small>R3→R7 増減</small><strong>{mesh.populationDeltaR3R7WeightedSum == null ? "—" : signed(mesh.populationDeltaR3R7WeightedSum, " 人")}</strong>
        <span>社会増減 {mesh.socialChangeNetWeightedSum == null ? "—" : signed(mesh.socialChangeNetWeightedSum, " 人")}</span>
        <span>増減被覆率 {percent(mesh.populationDeltaCoverageRatio)} · 社会増減被覆率 {percent(mesh.socialChangeCoverageRatio)}</span>
      </div></div>
      <figure className="sparkline">
        <figcaption>R3〜R7 5 年推移</figcaption>
        <svg role="img" aria-label="R3〜R7 の按分人口推移" viewBox="0 0 300 55">
          <path d={waveform(population, (i) => 23 + i * 64, y)} fill="none" stroke="var(--mint)" strokeWidth="2" />
          {population.map((value, index) => <g key={index}>
            {value != null && <circle cx={23 + index * 64} cy={y(value)} r="3" fill="var(--mint)"><title>{fmt(value, " 人")}</title></circle>}
            <text x={23 + index * 64} y="51" textAnchor="middle">R{index + 3}</text>
          </g>)}
        </svg>
      </figure>
      <p className="subnote">商業徒歩圏 {percent(mesh.commercialWalkCoverageRatio)} · 公共施設圏 {percent(mesh.publicFacilityCoverageRatio)}。公表範囲に基づく被覆率の下限。</p>
    </Card>}
    {urban && <>
      <Card title="にぎわいと歩きやすさ" note={`Overture ${urban.overtureRelease}`}>
        <div className="context-kpis"><div><small>Overture POI</small><strong>{fmt(urban.poiTotalCount, " 件")}</strong></div>
          <div><small>歩行者系道路比率</small><strong>{percent(urban.roadPedestrianRatio)}</strong></div></div>
        <div className="poi-bar" aria-hidden="true">{categories.map(([label, value, color]) =>
          <i key={label} style={{ flex: value, background: color }} />)}</div>
        <div className="poi-legend">{categories.map(([label, value, color]) =>
          <span key={label}><i style={{ background: color }} />{label} {fmt(value)}</span>)}</div>
        <dl className="compact-grid">{field("道路総延長", fmt(urban.roadTotalLengthM, " m"))}
          {field("道路密度", fmt(urban.roadDensityKmPerKm2, " km/km²"))}</dl>
      </Card>
      <Card title="車アクセス＆市営駐車場" note="2021年度センサス / R6 決算">
        <div className="card-subheading"><h4>最寄り道路交通センサス</h4>
          <span className="badge" data-status={urban.censusNearestVolumeStatus}>
            {urban.censusNearestVolumeStatus ? observationStatus[urban.censusNearestVolumeStatus] : "公表値欠測"}
          </span></div>
        <dl className="compact-grid">
          {field("参照点まで", fmt(urban.censusNearestDistanceM, " m"))}
          {field("区間番号", urban.censusNearestSectionId ?? "—")}
          {field("24h 交通量", fmt(urban.censusNearestVolume24h, " 台"))}
          {field("12h 交通量", fmt(urban.censusNearestVolume12h, " 台"))}
          {field("混雑度", fmt(urban.censusNearestCongestionRatio))}
          {field("観測時間", fmt(urban.censusNearestObservationHours, " 時間"))}
          {field("車線", fmt(urban.censusNearestLanes, " 車線"))}
          {field("路面電車の軌道", urban.censusNearestHasTramTrack == null ? "—" : urban.censusNearestHasTramTrack ? "あり" : "なし")}
        </dl>
        <figure className="census-chart"><figcaption>7〜18 時の昼間交通量（2021年度）</figcaption>
          {hourly.length ? <div className="census-bars">{hourly.map((value, index) => <div key={index}>
            <i data-missing={value === null} style={{ height: `${value == null ? 18 : Math.max(2, value / peak * 100)}%` }}
              title={`${index + 7} 時台 · ${value == null ? "欠測" : fmt(value, " 台")}`} /><span>{index + 7}</span>
          </div>)}</div> : <p className="subnote">時間帯別の公表値なし</p>}
        </figure>
        <div className="card-subheading"><h4>富山市営駐車場</h4></div>
        <dl className="compact-grid">
          {field("圏内施設", fmt(urban.municipalParkingCount, " 施設"))}
          {field("収容台数", fmt(urban.municipalParkingCapacity, " 台"))}
          {field("年間利用", fmt(urban.municipalParkingAnnualUsage, " 台"))}
          {field("最寄りまで", fmt(urban.municipalParkingNearestDistanceM, " m"))}
        </dl>
        <p className="subnote">{urban.municipalParkingScopeNote}</p>
      </Card>
    </>}
  </>;
}

function SitePicker({ label, sites, value, choose }: {
  label: string; sites: readonly Location[]; value: string; choose: (id: string) => void;
}) {
  return <label className="site-picker">{label}<select value={value} onChange={(event) => choose(event.target.value)}>
    {sites.map((site) => <option key={site.locationId} value={site.locationId}>{site.displayName}</option>)}
  </select></label>;
}

function Details({ site, sites, choose, rows, hour }: {
  site: Location; sites: readonly Location[]; choose: (id: string) => void;
  rows?: AnalyticsResult<PedestrianCount>; hour: number;
}) {
  return <>
    <Card title="観測地点">
      <SitePicker label="カメラ地点" sites={sites} value={site.locationId} choose={choose} />
      <dl className="compact-grid">
        {field("エリア", site.areaId)}{field("経度", site.longitude)}{field("緯度", site.latitude)}
        {field("座標精度", site.coordinatePrecision)}{field("座標参照系", site.crs)}
        {field("タイムゾーン", rows?.timezone ?? "Asia/Tokyo")}
      </dl>
      <p className="subnote">{site.coordinateBasisNote}</p>
    </Card>
    <Card title="延べ通過カウント" note={`${hour} 時台 · JST`}>
      {!rows ? <p role="status">観測データを取得中…</p> : <>
        <table><thead><tr><th scope="col">観測日</th><th scope="col">通過数</th><th scope="col">品質フラグ / 注記</th></tr></thead>
          <tbody>{[...rows.items].sort((a, b) => b.observedDateJst.localeCompare(a.observedDateJst)).map((row) =>
            <tr key={row.observedAtJst}><th scope="row"><time dateTime={row.observedDateJst}>{row.observedDateJst}</time></th>
              <td>{row.passingCount === null ? "未計測" : fmt(row.passingCount, " 人")}</td>
              <td><code>{row.qualityFlag}</code>{row.noticeText && <small>{row.noticeText}</small>}</td>
            </tr>)}</tbody>
        </table>
        {!rows.items.length && <p>条件に一致する観測枠がありません。</p>}
        {rows.notes.map((note) => <p className="subnote" key={note}>{note}</p>)}
      </>}
    </Card>
  </>;
}

function Comparison({ site, other, sites, choose, chooseOther, samples, primarySlot, otherSlot, contexts, radius }: {
  site: Location; other: Location; sites: readonly Location[]; choose: (id: string) => void; chooseOther: (id: string) => void;
  samples: readonly Sample[]; primarySlot: Slot; otherSlot: Slot; contexts: readonly LocationContextItem[]; radius: number;
}) {
  const get = (id: string) => contexts.find((item) => item.locationId === id);
  const { flow, metrics } = compareLocations(primarySlot, otherSlot, get(site.locationId), get(other.locationId));
  const names = [{ location: site, slot: primarySlot }, { location: other, slot: otherSlot }];
  const flowMax = Math.max(1, ...samples.map(({ value }) => value ?? 0));
  return <>
    <Card title="比較する 2 地点" note={`半径 ${radius}m`}>
      <div className="context-kpis">
        <SitePicker label="主地点" sites={sites} value={site.locationId} choose={choose} />
        <SitePicker label="比較地点" sites={sites.filter((entry) => entry.locationId !== site.locationId)}
          value={other.locationId} choose={chooseOther} />
      </div>
      <div className="context-kpis compare-sites">{names.map(({ location, slot }, index) => <div key={location.locationId}>
        <small>{location.displayName}</small><strong>{observationLabel(slot.value)}{slot.value ? " 人" : ""}</strong>
        <Meter value={(slot.value ?? 0) / flowMax} color={index ? "var(--coral)" : "var(--cyan)"} />
        <span>{location.coordinatePrecision}</span><span>{slot.quality}</span>{slot.notice && <span>{slot.notice}</span>}
      </div>)}</div>
      <p className="comparison-delta">差分 {signed(flow.delta, " 人")} · 増減率 {rateLabel(flow)}</p>
    </Card>
    <Card title="人流 × 都市構造 対比" note="左 主地点 / 右 比較地点">
      {!get(site.locationId) && !get(other.locationId) && <p className="subnote">比較地点の準静的都市特徴量がありません。</p>}
      {metrics.map(({ label, unit, a, b, widthA, widthB }) => <div className="compare-row" key={label}>
        <p>{label}</p><div><b>{fmt(a, unit)}</b><Meter value={widthA} color="var(--cyan)" />
          <Meter value={widthB} color="var(--coral)" /><b>{fmt(b, unit)}</b></div>
      </div>)}
    </Card>
  </>;
}

interface Props {
  tab: Tab; chooseTab: (tab: Tab) => void; close: () => void;
  site: Location; other?: Location; sites: readonly Location[];
  choose: (id: string) => void; chooseOther: (id: string) => void;
  radius: 250 | 500; setRadius: (radius: 250 | 500) => void;
  contexts?: readonly LocationContextItem[]; contextsAvailable: boolean;
  primarySlot: Slot; otherSlot: Slot; samples: readonly Sample[]; hour: number;
  rows?: AnalyticsResult<PedestrianCount>;
  sources: readonly Provenance[]; notes: readonly string[]; basemap: Basemap;
}

export function Drawer(props: Props) {
  const { tab, chooseTab, close, site, radius, setRadius, contexts, notes, sources } = props;
  const base = BASEMAPS[props.basemap];
  const id = (tab: Tab) => `drawer-tab-${tab}`;
  return <aside className="drawer" aria-label="地点詳細">
    <header className="drawer-heading">
      <div><div className="eyebrow">地点 {site.locationId}</div><h2>{site.displayName}</h2>
        <div className="drawer-badges"><span className="badge">{areaName(site.areaId)}</span>
          {contexts?.find((item) => item.locationId === site.locationId)?.dataClassification === "estimated" &&
            <span className="badge">推定 · estimated</span>}</div></div>
      <button type="button" className="icon-button" aria-label="詳細を閉じる" onClick={close}><Icon name="close" /></button>
      <Segment<250 | 500> label="集計半径" options={[[250, "250m"], [500, "500m"]]} value={radius} choose={setRadius} />
    </header>
    <div className="drawer-tabs" role="tablist" aria-label="地点詳細の表示">
      {tabs.map(([value, name], index) => <button key={value} id={id(value)} type="button" role="tab" aria-selected={tab === value}
        aria-controls="drawer-panel" tabIndex={tab === value ? 0 : -1} onClick={() => chooseTab(value)} onKeyDown={(event) => {
          const next = event.key === "ArrowRight" ? (index + 1) % tabs.length :
            event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : undefined;
          if (next === undefined) return;
          event.preventDefault();
          chooseTab(tabs[next][0]);
          document.getElementById(id(tabs[next][0]))?.focus();
        }}>{name}</button>)}
    </div>
    <div className="drawer-body" id="drawer-panel" role="tabpanel" aria-labelledby={id(tab)} key={tab}>
      {tab === "context" && (contexts ? <Profile {...props} contexts={contexts} available={props.contextsAvailable} /> :
        <p role="status" className="context-empty">都市特徴量を取得中…</p>)}
      {tab === "compare" && (props.other ? <Comparison {...props} other={props.other} contexts={contexts ?? []} /> : <p className="context-empty">比較できる地点がありません。</p>)}
      {tab === "details" && <Details {...props} />}
      {tab === "sources" && <>
        <Card title="データの出典">
          <ul className="source-list">{sources.map((source) =>
            <li key={`${source.sourceId}/${source.datasetVersion}/${source.sourceName}`}>
              <strong>{source.sourceUrl ? <a href={source.sourceUrl} target="_blank" rel="noreferrer">{source.sourceName}</a> : source.sourceName}</strong>
              {sourceLines(source).slice(1).map((line) => <span key={line}>{line}</span>)}
              <small>{source.licenseNote} · {source.dataClassification}</small>
              <small>版 {source.datasetVersion} · 取得 <time dateTime={source.fetchedAtJst}>{source.fetchedAtJst}</time></small>
            </li>)}
          </ul>
        </Card>
        <Card title="背景地図の出典"><p>{base.url ? <a href={base.url} target="_blank" rel="noreferrer">{base.source}</a> : base.source}</p></Card>
        <Card title="分析上の注記">{notes.map((note) => <p className="subnote" key={note}>{note}</p>)}
          <p className="subnote">比較は観測値の差を示します。この比較からイベントや都市構造の因果効果は推定できません。</p></Card>
      </>}
    </div>
  </aside>;
}
