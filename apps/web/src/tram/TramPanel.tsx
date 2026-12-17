import type { TramNetwork } from "../../../../src/contracts/models.js";
import { densityColorHex, feedLabel } from "./analysis.js";
import type { TramFeed } from "./analysis.js";

export function TramPanel({ network, feed, reference, scheduleMissing }: {
  network?: TramNetwork; feed: TramFeed; reference?: string; scheduleMissing: boolean;
}) {
  return <section className="tram-panel">
    <h2>路面電車</h2>
    {scheduleMissing && <p className="tram-warning">この日の発車予定は未収録です。</p>}
    {network && !scheduleMissing &&
      <div className="tram-density-key" aria-label="予定発車本数の凡例">
        {[0, 4, 14, 25].map((count) => <span key={count}><i style={{ color: densityColorHex(count) }} />
          {count === 0 ? "0 点線" : count === 25 ? "25+ 本/時" : count}</span>)}
      </div>}
    {feed.validityStatus === "outside_feed_validity" ? <p className="tram-warning">{feedLabel(feed)}</p> :
      feed.validityStatus === "valid" && reference && <p className="tram-reference">参照 {reference}</p>}
  </section>;
}
