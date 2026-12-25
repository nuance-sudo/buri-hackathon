// Offline fixture. The panel and action application are real, the choices and
// counts are scripted. Never forward a request to a network endpoint.
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { PreviewAuthProvider } from "../../apps/web/src/api/client.js";
import { ConversationPanel } from "../../apps/web/src/conversation/ConversationPanel.js";
import { initialSelection } from "../../apps/web/src/conversation/selection-state.js";
import { labels } from "../../apps/web/src/conversation/snapshot.js";
import { b3Sites } from "../../src/conversation/b3.js";
import { cases } from "../b45/cases.mjs";
import { fixture } from "../conversation-eval/replay.mjs";

const auth = { token: "synthetic", apiOrigin: import.meta.env.VITE_CONVERSATION_ORIGIN, onUnauthorized() {} };
window.fetch = async (url, init) => {
  if (url !== auth.apiOrigin + "/conversation" || init?.method !== "POST")
    throw Error("Offline dialogue fixture");
  const body = JSON.parse(init.body);
  if (body.b45 !== true || body.phase !== "submit") throw Error("Expected a B-4/B-5 submission");
  init.signal?.throwIfAborted();
  window.b45Calls.push(body);
  const id = window.nextMockId || cases.find(c => c.text === body.text)?.id || "none";
  window.nextMockId = undefined;
  return Response.json({ id });
};

function snapshot() {
  const data = fixture();
  const { calendar, sites, days, predictions } = data;
  const today = calendar.today = "2026-06-14";
  calendar.observed.add("2026-06-12");
  data.available = [...calendar.observed].sort();
  data.stops = [];
  sites.forEach((site, i) => { site.displayName = b3Sites[i]; });
  // A morning rush, a lunchtime peak and a later return commute.
  const profile = [0, 0, 0, 0, 0, 24, 57, 157, 296, 222, 184, 218, 347, 309, 251, 214, 229, 315, 369, 238, 153, 97, 64, 28];
  const shares = [.04, .11, .19, .18, .17, .14, .09, .08, .52, .48];
  function count(site, hour, day) {
    const id = Number(site.locationId);
    return Math.round(profile[hour] * (.65 + (id * 7 % 27) / 22) * (.85 + ((day + id) % 6) * .06));
  }
  data.available.forEach((date, day) => {
    days.set(date, {
      hasAttributes: true, weather: [],
      observe(site, hour, age) {
        if (hour < 5 || hour > 23) return null;
        return Math.round(count(site, hour, day) * (age == null ? 1 : shares[age]));
      },
    });
  });
  days.set(today, { hasAttributes: false, weather: [], observe: () => null });
  data.loadWeather = async () => [];
  predictions.clear();
  predictions.set(today, {
    models: [{ label: "合成データ", issuedAt: "2026-06-13 20:00 JST" }],
    sites: sites.map(site => ({
      ...site, predictions: { latest: profile.map((_, h) => h < 5 ? null : count(site, h, data.available.length)) },
    })),
  });
  calendar.predicted = new Set([today]);
  data.festival = {
    event: { eventName: "まちなか広場の催し（架空）" },
    session: { dateJst: calendar.latest }, venue: { displayName: "グランドプラザ" },
  };
  return data;
}

function Panel() {
  const [data] = useState(snapshot);
  const [current, setCurrent] = useState(() => initialSelection(data.sites, data.calendar.latest, data.version));
  const bridge = useRef(null);
  const { places, hour, age, date, forecast, revision } = current;
  const state = { places: places.map(site => site.locationId), hour, age, date, forecast, revision };
  const caption = current.view === "home" ? "地点を選んでください" :
    [places.map(site => site.displayName).join(" と "), date, hour + "時台", age == null ? "全体" : labels[age],
      forecast ? "予測" : "実測"].join(" ・ ");
  return <PreviewAuthProvider value={auth}>
    <ConversationPanel open data={data} committed={current} move={setCurrent}
      bridge={bridge} camera={() => undefined} onOpen={() => {}} onClose={() => {}} />
    <output id="selection" data-state={JSON.stringify(state)}>{caption}</output>
  </PreviewAuthProvider>;
}

const root = createRoot(document.getElementById("root"));
let mount = 0;
window.resetPanel = () => {
  window.b45Calls = [];
  window.nextMockId = undefined;
  flushSync(() => root.render(<Panel key={++mount} />));
};
window.resetPanel();
