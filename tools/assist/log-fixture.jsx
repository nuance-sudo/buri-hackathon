// Exercise the public panel with synthetic selections and an in-memory API.
import { createRoot } from "react-dom/client";
import { useRef, useState } from "react";
import { fixture } from "../conversation-eval/replay.mjs";
import { PreviewAuthProvider } from "../../apps/web/src/api/client.js";
import { initialSelection } from "../../apps/web/src/conversation/selection-state.js";
import { ConversationPanel } from "../../apps/web/src/conversation/ConversationPanel.js";

const data = fixture();
data.calendar.observed.add("2026-06-12");
data.days.set("2026-06-12",data.days.get("2026-06-13"));
const guest = location.search.includes("guest");
const auth = { token: guest ? "" : "fixture-token", guest, eventOpen: guest || location.search.includes("exhibition") };
const session = { id: "abcd1234ef56", startedAt: Date.now() };
window.logs = [];
window.layouts = [];
window.inquiries = [];
window.fetch = async (url, options) => {
  const body = JSON.parse(options.body);
  if (url.endsWith("/test-log")) {
    window.logs.push(body);
    return Response.json(session);
  }
  if (url.endsWith("/conversation") && body.eventInquiry) {
    window.inquiries.push({method:options.method,body});
    if (window.eventReply === "failure") return new Response(null,{status:503});
    // Ignore abort to simulate a successful response that arrives after a UI change.
    if (window.eventReply === "delay") {
      await new Promise(resolve => { window.releaseInquiry = resolve; });
      return Response.json({intent:"search"});
    }
    return Response.json({intent:window.eventReply});
  }
  if (url.endsWith("/conversation") && body.assistB) {
    window.layouts.push(body);
    if (body.text === "失敗") return new Response(null,{status:500});
    if (body.text === "取消") {
      await new Promise((_,reject)=>options.signal.addEventListener("abort",()=>reject(options.signal.reason)));
    }
    if (body.text.includes("いちばんにぎわうのは")) {
      return Response.json({card:"peak",readiness:"ready",showLocation:"hide",showCalendar:"hide",
        showAge:"hide",showGender:"hide",showTime:"hide",multiDay:"no",answerability:"direct"});
    }
    if (body.answerability && !body.responses) {
      return Response.json({card:"compare",readiness:"select",showLocation:"hide",showCalendar:"hide",
        showAge:"hide",showGender:"hide",showTime:"hide",multiDay:"no",answerability:"reasoning"});
    }
    if (body.text.includes("上限テスト")) {
      return Response.json({card:"single",readiness:"select",showLocation:"ask",showCalendar:"hide",
        showAge:"hide",showGender:"hide",showTime:"ask",multiDay:"no",answerability:"clarify",
        generation:{error:"limit"}});
    }
    if (body.text.includes("差が一番") || body.text.includes("差が開く") || body.context?.followUp) {
      const max = body.text.includes("差が開く");
      return Response.json({card:"compare",readiness:"select",showLocation:"hide",showCalendar:"hide",
        showAge:"hide",showGender:"hide",showTime:"hide",multiDay:"no",answerability:"clarify",
        generation:{plan:{operation:max?"max_gap":"min_gap",text:"時間ごとの通過数の差を比べます。",view:"bars",threshold:null}}});
    }
    if (body.responses === "include_clarify") {
      return Response.json({card:"single",readiness:"select",showLocation:"ask",showCalendar:"hide",
        showAge:"hide",showGender:"hide",showTime:"ask",multiDay:"no",answerability:"clarify",
        generation:{plan:{operation:"clarify",text:"何時ごろですか？",view:"table",threshold:null}}});
    }
    return Response.json({card:"peak",readiness:"ready",showLocation:"show",showCalendar:"hide",
      showAge:"hide",showGender:"hide",showTime:"hide",multiDay:"no"});
  }
  throw Error("unexpected request");
};
function App() {
  const [plan, move] = useState(() =>
    initialSelection(data.sites, data.calendar.latest, data.version),
  );
  const bridge = useRef(null);
  const [open, setOpen] = useState(!location.search.includes("pin"));
  return (
    <PreviewAuthProvider value={auth}>
      {!open && (
        <button
          onClick={() => {
            setOpen(true);
            bridge.current.pick("09", true);
          }}
        >
          ピンを選択
        </button>
      )}
      <ConversationPanel
        data={data}
        committed={plan}
        move={move}
        open={open}
        bridge={bridge}
        camera={() => undefined}
        onOpen={() => {}}
        onClose={() => {}}
      />
    </PreviewAuthProvider>
  );
}
createRoot(document.body).render(<App />);
