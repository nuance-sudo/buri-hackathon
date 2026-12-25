import "../../apps/web/src/conversation/conversation.css";
import "./panel.jsx";
import { cases } from "../b45/cases.mjs";

const $ = id => document.getElementById(id);
const titles = ["日付比較を別の場所でも", "最初と二つ目の場所を訂正", "比較相手だけを入れ替える",
  "駅の北側を選ぶ", "「若い人」を年代で選ぶ", "差の理由と近くの催し", "二地点を前日・30代で比べる"];
titles.forEach((title, i) => $("case").add(new Option((i + 1) + "　" + title, i + 1)));
$("case").value = "4";
let group;
const mode = () => new URLSearchParams(location.search).get("dialogue") === "b4" ? "b4" : "b5";

function send(text) {
  const field = document.querySelector(".msg-compose textarea");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  queueMicrotask(() => field.form.requestSubmit());
}
function update() {
  const turns = [...document.querySelectorAll(".msg-turn")].map(el => el.dataset.b45);
  const last = turns.at(-1);
  let step = 0;
  for (const id of turns) {
    if (mode() === "b5" && group[step]?.id.startsWith("ask:") && id === group[step + 1]?.id) step++;
    if (id !== group[step]?.id) { step = -1; break; }
    step++;
  }
  const done = step === group.length;
  const prompt = mode() === "b5" && last?.startsWith("ask:");
  [...$("steps").children].forEach((b, i) => {
    b.disabled = i !== step || prompt;
    b.toggleAttribute("data-past", i < step);
  });
  $("count").textContent = "模擬判定 " + window.b45Calls.length + " 回";
  $("tip").textContent = step < 0 ? "別の条件を選びました。表示条件を確認し、最初から試せます。" :
    done ? "完了。下の表示条件を確認して、もう一方の方式でも試せます。" :
    prompt ? "会話パネルで「" + (last === "ask:north" ? "北口・中央" : "20代") + "」を選んでください。" :
    "枠のある例文を押して送信します。";
  const intro = document.querySelector(".msg-welcome p");
  const message = "例文を順番に試せます。この画面ではAIを呼び出さず、例文に決められた操作を返します。";
  if (intro && intro.textContent !== message) intro.textContent = message;
}
function reset() {
  window.resetPanel();
  group = cases.filter(c => c.group === Number($("case").value));
  document.querySelectorAll("[data-mode]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.mode === mode())));
  $("steps").replaceChildren(...group.map((c, i) => {
    const b = document.createElement("button");
    const prior = group[i - 1]?.id;
    b.textContent = mode() === "b5" && prior?.startsWith("ask:")
      ? "画面で「" + (prior === "ask:north" ? "北口・中央" : "20代") + "」を選択" : c.text;
    b.onclick = () => send(c.text);
    return b;
  }));
  update();
}
document.querySelectorAll("[data-mode]").forEach(b => b.onclick = () => {
  const url = new URL(location.href);
  url.searchParams.set("dialogue", b.dataset.mode);
  try { history.replaceState(null, "", url); } catch { location.href = url.href; return; }
  reset();
});
$("case").onchange = reset;
$("reset").onclick = reset;
new MutationObserver(update).observe($("root"), { subtree: true, childList: true, attributes: true, attributeFilter: ["data-b45"] });
reset();
