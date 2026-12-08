import type { TramNetwork } from "../../../../src/contracts/models.js";
import { Segment } from "../pulse/ui.js";
import { densityColorHex, feedLabel, TRAM_AVERAGE_NOTE, TRAM_SCHEDULE_NOTE, TRAM_WALK_NOTE } from "./analysis.js";
import type { TramFeed, TramMode } from "./analysis.js";

export function TramPanel({ show, setShow, mode, setMode, accessLine, setAccessLine, hasCamera, network, networkNote, feed, reference }: {
  show: boolean; setShow: (show: boolean) => void; mode: TramMode; setMode: (mode: TramMode) => void;
  accessLine: boolean; setAccessLine: (show: boolean) => void; hasCamera: boolean;
  network?: TramNetwork; networkNote?: string; feed: TramFeed; reference?: string;
}) {
  const groups = new Map<string, { color: string; labels: Set<string> }>();
  for (const route of network?.routes ?? []) {
    const group = groups.get(route.group) ?? { color: route.color, labels: new Set<string>() };
    group.labels.add(route.label);
    groups.set(route.group, group);
  }
  return <section className="tram-panel">
    <h2>路面電車</h2>
    <label><input type="checkbox" checked={show} onChange={(event) => setShow(event.target.checked)} />路面電車（TRAM）を表示</label>
    <Segment<TramMode> label="路面電車の表示方法" options={[["density", "ダイヤ密度グロー"], ["systems", "系統別カラー"]]}
      value={mode} choose={setMode} />
    <label><input type="checkbox" checked={accessLine} disabled={!show || !hasCamera}
      onChange={(event) => setAccessLine(event.target.checked)} />最寄り電停への直線アクセス線</label>
    {accessLine && show && <p className="subnote">{TRAM_WALK_NOTE}</p>}
    {show && mode === "density" && network && <>
      <div className="tram-density-key" aria-label="予定発車本数の凡例">
        {[0, 4, 14, 25].map((count) => <span key={count}><i style={{ color: densityColorHex(count) }} />
          {count === 0 ? "0 点線" : count === 25 ? "25+ 本/時" : count}</span>)}
      </div>
      <p className="subnote">0 本は消灯した点線。有効期間外（null）はデータなし。</p>
    </>}
    {show && mode === "systems" && groups.size > 0 && <ul className="tram-system-key" aria-label="系統色の凡例">
      {[...groups].map(([id, { color, labels }]) => <li key={id}><i style={{ color }} />{[...labels].join("・")}</li>)}
    </ul>}
    {!network && networkNote && <p className="subnote">{networkNote}</p>}
    {reference && <p className="tram-reference">参照ダイヤ <strong>{reference}</strong><small>{TRAM_AVERAGE_NOTE}</small></p>}
    <p className={feed.validityStatus === "outside_feed_validity" ? "tram-warning" : "subnote"}>{feedLabel(feed)}</p>
    <p className="subnote">{TRAM_SCHEDULE_NOTE}</p>
  </section>;
}
