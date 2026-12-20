import type { LocationContextResult } from "../../../../src/contracts/models.js";
import { useApi } from "../api/client.js";
import { fmt } from "../pulse/analysis.js";
import { AttributePanel } from "../pulse/AttributePanel.js";
import { useAttributes } from "../pulse/attributes.js";
import type { DayEventEntry } from "../pulse/Calendar.js";
import { Profile, SitePicker } from "../pulse/Drawer.js";
import type { Sample } from "../pulse/PulseMap.js";
import { Segment } from "../pulse/ui.js";
import { labels, type Aggregate, type DemoData, type Selection } from "./snapshot.js";

export type ProfileTab = "attributes" | "context";

interface CityProfileProps {
  data: DemoData;
  plan: Selection;
  hour: number;
  aggregate: Aggregate | null;
  samples: readonly Sample[];
  events: readonly DayEventEntry[];
  tab: ProfileTab;
  chooseTab: (tab: ProfileTab) => void;
  radius: 250 | 500;
  setRadius: (radius: 250 | 500) => void;
  pick: (id: string) => void;
  seek: (hour: number) => void;
  close: () => void;
}

export function CityProfile({
  data, plan, hour, aggregate, samples, events, tab, chooseTab, radius, setRadius, pick, seek, close,
}: CityProfileProps) {
  const { date, places, age, forecast } = plan;
  const site = places[0];
  const ageLabel = age === null ? undefined : labels[age];
  const attributes = useAttributes(site, date, hour, !forecast && tab === "attributes", undefined, null, () => {}, data);
  const context = useApi<LocationContextResult>("location-context", { radiusM: radius }, tab === "context", data);

  function chooseWindow(start: number, end: number) {
    attributes.setDuration(Math.max(1, end - start));
    if (start !== hour) seek(start);
  }

  const mapValue = samples.find((entry) => entry.site.locationId === site.locationId)?.value ?? null;
  const period = aggregate?.label ?? hour + "時台";
  const unit = " " + (aggregate?.unit ?? "件");
  const picker = <SitePicker label="観測地点" sites={data.sites} value={site.locationId} choose={pick} />;

  return (
    <aside className="assistant-slot" aria-label="都市プロファイル">
      <div className="live-panel city-profile">
        <header>
          <h2>都市プロファイル</h2>
          <button type="button" className="lp-close" aria-label="詳細を閉じる" onClick={close}>×</button>
        </header>
        <div className="profile-tabs">
          <Segment<ProfileTab> label="都市プロファイルの表示項目" value={tab} choose={chooseTab}
            options={[["attributes", "通行者"], ["context", "周辺環境"]]} />
        </div>
        <div className="drawer-body" key={tab}>
          {tab === "attributes" && (forecast ? (
            <section className="context-card">
              <header><h3>{date} · 予測</h3><small>{period} JST</small></header>
              {picker}
              <div className="forecast-reading">
                <span>予測通過数（全体）</span>
                <strong>{mapValue === null ? "予測なし" : fmt(mapValue, unit)}</strong>
              </div>
              <p className="subnote">予測は全体の通過数のみです。年代・性別の内訳は実測のある日で「実測」を選ぶと確認できます。</p>
            </section>
          ) : <>
            {(ageLabel || aggregate) && <p className="profile-scope-note">
              地図上の{ageLabel ? "推定" + ageLabel : "全体"}（{period}）は{mapValue === null ? "データなし" : fmt(mapValue, unit)}。
              下の内訳は指定した時間帯の全通過数が対象です。
            </p>}
            <AttributePanel attributes={attributes} site={site} hour={hour} chooseWindow={chooseWindow}
              colored={false} events={events}>{picker}</AttributePanel>
          </>)}
          {tab === "context" && <>
            <div className="profile-controls">
              {picker}
              <Segment<250 | 500> label="集計半径" options={[[250, "250m"], [500, "500m"]]} value={radius} choose={setRadius} />
            </div>
            {context?.error ? <p role="alert" className="context-empty">{context.error}</p> : !context?.result ? (
              <p role="status" className="context-empty">周辺環境を読み込んでいます…</p>
            ) : (
              <Profile
                site={site}
                contexts={context.result.items}
                available={context.result.items.length > 0}
                radius={radius}
                hour={hour}
                samples={samples}
                flow={{
                  label: `${forecast ? "予測" : "通行量"}（${ageLabel ? ageLabel + " · " : ""}${period}）`,
                  unit,
                }}
              />
            )}
          </>}
        </div>
      </div>
    </aside>
  );
}
