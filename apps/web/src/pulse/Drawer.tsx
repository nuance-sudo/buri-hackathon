import type { ReactNode } from "react";
import type {
  Location, LocationContextItem, Provenance,
} from "../../../../src/contracts/models.js";
import { areaName, compareLocations, fmt, observationLabel, percent, rateLabel, signed, slotAt, sourceLines, waveform } from "./analysis.js";
import type { Sample } from "./PulseMap.js";
import { BASEMAPS } from "./basemaps.js";
import type { Basemap } from "./basemaps.js";
import { PairComparison } from "./PairComparison.js";
import { AttributePanel, type AttributeProps } from "./AttributePanel.js";
import { Icon, Segment } from "./ui.js";

import { feedLabel } from "../tram/analysis.js";
import type { TramFeed } from "../tram/analysis.js";

export type Tab = "attributes" | "context" | "compare" | "sources";
const tabs: readonly [Tab, string][] = [
  ["context", "都市プロファイル"], ["attributes", "通行者"], ["compare", "2 地点比較"], ["sources", "出典"],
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

export function Profile({ site, contexts, samples, radius, hour, available, flow }: {
  site: Location; contexts: readonly LocationContextItem[]; samples: readonly Sample[];
  radius: number; hour: number; available: boolean; flow?: { label: string; unit: string };
}) {
  const context = contexts.find((item) => item.locationId === site.locationId);
  if (!context) return <p className="context-empty">{available ? "この地点の準静的都市特徴量はありません。" : unavailable}</p>;
  const { mesh, urban, populationSeries } = context;
  const observed = (id: string) => samples.find(({ site }) => site.locationId === id)?.value ?? null;
  const sites = samples.map((sample) => sample.site.locationId);
  const getContext = (id: string) => contexts.find((item) => item.locationId === id);
  const age = samples[0]?.ageLabel;
  const positions = [
    [flow?.label ?? `通行量（${age ? age + " · " : ""}${hour}時）`, observed, flow?.unit ?? (age ? " 件" : " 人"), "#69def0"],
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
          <b>{value == null && get === observed ? "未計測" : fmt(value, unit)}</b></div>;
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
      <p className="subnote">商業徒歩圏 {percent(mesh.commercialWalkCoverageRatio)} · 公共施設圏 {percent(mesh.publicFacilityCoverageRatio)}</p>
    </Card>}
    {urban && (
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
    )}
  </>;
}

export function SitePicker({ label, sites, value, choose }: {
  label: string; sites: readonly Location[]; value: string; choose: (id: string) => void;
}) {
  return <label className="site-picker">{label}<select value={value} onChange={(event) => choose(event.target.value)}>
    {sites.map((site) => <option key={site.locationId} value={site.locationId}>{site.displayName}</option>)}
  </select></label>;
}

function Comparison(props: Props & { other: Location; contexts: readonly LocationContextItem[] }) {
  const { site, other, sites, choose, chooseOther, samples, primarySlot, otherSlot, contexts, radius, attributes } = props;
  const get = (id: string) => contexts.find((item) => item.locationId === id);
  const { flow, metrics } = compareLocations(primarySlot, otherSlot, get(site.locationId), get(other.locationId));
  const names = [{ location: site, slot: primarySlot }, { location: other, slot: otherSlot }];
  const flowMax = Math.max(1, ...samples.map(({ value }) => value ?? 0));
  return <>
    <Card title="比較する 2 地点" note={attributes ? "通過数は各カメラの観測値" : `半径 ${radius}m`}>
      <div className="context-kpis">
        <SitePicker label="主地点" sites={sites} value={site.locationId} choose={choose} />
        <SitePicker label="比較地点" sites={sites.filter((entry) => entry.locationId !== site.locationId)}
          value={other.locationId} choose={chooseOther} />
      </div>
      {attributes ? <PairComparison {...props} attributes={attributes} /> : <>
        <div className="context-kpis compare-sites">{names.map(({ location, slot }, index) => <div key={location.locationId}>
          <small>{location.displayName}</small><strong>{observationLabel(slot.value)}{slot.value ? " 人" : ""}</strong>
          <Meter value={(slot.value ?? 0) / flowMax} color={index ? "var(--coral)" : "var(--cyan)"} />
          <span>{location.coordinatePrecision}</span><span>{slot.quality}</span>{slot.notice && <span>{slot.notice}</span>}
        </div>)}</div>
        <p className="comparison-delta">差分 {signed(flow.delta, " 人")} · 増減率 {rateLabel(flow)}</p>
      </>}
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

interface Props extends AttributeProps {
  tab: Tab; chooseTab: (tab: Tab) => void; close: () => void;
  site: Location; other?: Location; sites: readonly Location[];
  choose: (id: string) => void; chooseOther: (id: string) => void;
  radius: 250 | 500; setRadius: (radius: 250 | 500) => void;
  contexts?: readonly LocationContextItem[]; contextsAvailable: boolean;
  primarySlot: Slot; otherSlot: Slot; samples: readonly Sample[]; hour: number;
  sources: readonly Provenance[]; basemap: Basemap;
  tramFeed: TramFeed;
}

export function Drawer(props: Props) {
  const { tab, chooseTab, close, site, radius, setRadius, contexts, sources, tramFeed } = props;
  const base = BASEMAPS[props.basemap];
  const id = (tab: Tab) => `drawer-tab-${tab}`;
  return <aside className="drawer" aria-label="地点詳細">
    <header className="drawer-heading">
      <div><div className="eyebrow">地点 {site.locationId}</div><h2>{site.displayName}</h2>
        <div className="drawer-badges"><span className="badge">{areaName(site.areaId)}</span>
          {contexts?.find((item) => item.locationId === site.locationId)?.dataClassification === "estimated" &&
            <span className="badge">推定 · estimated</span>}</div></div>
      <button type="button" className="icon-button" aria-label="詳細を閉じる" onClick={close}><Icon name="close" /></button>
      {tab !== "attributes" && <Segment<250 | 500> label="集計半径" options={[[250, "250m"], [500, "500m"]]} value={radius} choose={setRadius} />}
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
      {tab === "context" && <>
        {contexts ? <Profile {...props} contexts={contexts} available={props.contextsAvailable} /> :
          <p role="status" className="context-empty">都市特徴量を取得中…</p>}
      </>}
      {tab === "attributes" && <AttributePanel {...props}>
        <SitePicker label="観測地点" sites={props.sites} value={site.locationId} choose={props.choose} />
      </AttributePanel>}
      {tab === "compare" && (props.other ? <Comparison {...props} other={props.other} contexts={contexts ?? []} /> : <p className="context-empty">比較できる地点がありません。</p>)}
      {tab === "sources" && <>
        <details className="source-details" open>
          <summary>データの出典</summary>
          {tramFeed.validityStatus === "valid" && <p>{feedLabel(tramFeed)}</p>}
          <ul className="source-list">{sources.map((source) =>
            <li key={`${source.sourceId}/${source.datasetVersion}/${source.sourceName}`}>
              <div><strong>{source.sourceUrl ? <a href={source.sourceUrl} target="_blank" rel="noreferrer">{source.sourceName}</a> : source.sourceName}</strong>
                <small>{source.dataClassification}</small></div>
              <small>{[...sourceLines(source).slice(1), source.licenseNote].filter(Boolean).join(" · ")}</small>
              <small>版 {source.datasetVersion} · 取得 <time dateTime={source.fetchedAtJst}>{source.fetchedAtJst}</time></small>
            </li>)}
          </ul>
        </details>
        <details className="source-details" open>
          <summary>背景地図の出典</summary>
          <p>{base.url ? <a href={base.url} target="_blank" rel="noreferrer">{base.source}</a> : base.source}</p>
        </details>
      </>}
    </div>
  </aside>;
}
