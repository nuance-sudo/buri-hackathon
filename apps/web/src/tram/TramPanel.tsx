import type { TramNetwork } from "../../../../src/contracts/models.js";
import { Segment } from "../pulse/ui.js";
import { densityColorHex, feedLabel } from "./analysis.js";
import type { TramFeed, TramMode } from "./analysis.js";

export function TramPanel({ show, setShow, mode, setMode, accessLine, setAccessLine, hasCamera, network, feed, reference, scheduleMissing }: {
  show: boolean; setShow: (show: boolean) => void; mode: TramMode; setMode: (mode: TramMode) => void;
  accessLine: boolean; setAccessLine: (show: boolean) => void; hasCamera: boolean;
  network?: TramNetwork; feed: TramFeed; reference?: string; scheduleMissing: boolean;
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
    {show && scheduleMissing && <p className="tram-warning">この日の発車予定は未収録です。</p>}
    {show && mode === "density" && network && !scheduleMissing &&
      <div className="tram-density-key" aria-label="予定発車本数の凡例">
        {[0, 4, 14, 25].map((count) => <span key={count}><i style={{ color: densityColorHex(count) }} />
          {count === 0 ? "0 点線" : count === 25 ? "25+ 本/時" : count}</span>)}
      </div>}
    {show && mode === "systems" && groups.size > 0 && <ul className="tram-system-key" aria-label="系統色の凡例">
      {[...groups].map(([id, { color, labels }]) => <li key={id}><i style={{ color }} />{[...labels].join("・")}</li>)}
    </ul>}
    {show && (feed.validityStatus === "outside_feed_validity" ? <p className="tram-warning">{feedLabel(feed)}</p> :
      feed.validityStatus === "valid" && reference && <p className="tram-reference">参照 {reference}</p>)}
  </section>;
}
