import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { fixture } from "../replay.mjs";
import { cameraNames, cardNames } from "../../../src/conversation/assist.ts";
import { AssistPanel } from "../../../apps/web/src/conversation/AssistPanel.tsx";
import { interpretDraft } from "../../../apps/web/src/conversation/assist-draft.ts";
import { initialSelection } from "../../../apps/web/src/conversation/selection-state.ts";

const data = fixture();
const plan = initialSelection(data.sites, data.calendar.latest);
const root = createRoot(
  document.body.appendChild(document.createElement("div")),
);
const all = (selector) => [...document.querySelectorAll(selector)];
const id = (button) =>
  data.sites[cameraNames.indexOf(button.textContent)].locationId;
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
const click = (button) => flushSync(() => button.click());
let serial = 0;

// Read the real controls. Never force a disabled candidate or preselect a gold location.
window.probe = async (item, hint, primary = false) => {
  let applied;
  const props = {
    data,
    plan,
    actions: { current: null },
    cancel() {},
    apply(p) {
      applied = p;
    },
    suggest: (_, done) => done(hint),
  };
  flushSync(() => root.render(<AssistPanel key={++serial} {...props} />));
  const input = document.querySelector("input");
  const start = performance.now();
  flushSync(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set.call(input, item.text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  if (hint) click(document.querySelector(".as-ai > button"));
  await frame();
  await frame();
  const renderMs = performance.now() - start;
  const draft = interpretDraft(item.text, plan, data.sites, data.calendar);
  const tabs = all(".as-tabs button");
  const active = tabs.findIndex(
    (b) => b.getAttribute("aria-pressed") === "true",
  );
  if (Object.keys(cardNames)[active] !== draft.card)
    throw Error("Panel mismatch");
  const cards = [draft.card];
  const buttons = () => all(".as-ai .as-options button:not(:disabled)");
  const offered = buttons().find(
    (b) => b.textContent === cardNames[hint?.card],
  );
  if (offered && hint.card !== draft.card) cards.push(hint.card);
  const condition = {
    ...draft.plan,
    askAge: draft.askAge,
    askTime: draft.askTime,
    issue: !!draft.issue,
  };
  delete condition.places;
  if (draft.issue) condition.warning = draft.issue;
  const selects = () => all(".as-pair select");
  const chosen = () => selects().map((s) => s.value || null);
  const candidates = () => {
    const quick = all(
      ".as-pair + p + .as-options button:not(:disabled)",
    ).filter((b) => cameraNames.includes(b.textContent));
    const ai = buttons().filter((b) => cameraNames.includes(b.textContent));
    return [...new Map([...quick, ...ai].map((b) => [id(b), b])).values()];
  };
  const initial = { chosen: chosen(), options: candidates().map(id) };
  // Primary path follows the first location. Coverage follows an acceptable
  // enabled button, including the second slot exposed by choosing the first.
  const top = [...initial.chosen];
  const open = top.indexOf(null);
  if (open >= 0) top[open] = initial.options[0];
  if (primary === true) {
    click(candidates()[0]);
    return candidates().map(id)[0];
  }
  if (primary) top[1] = primary.second;
  else if (open === 0 && top.length === 2 && !top[1]) {
    const second = await window.probe(item, hint, true);
    return window.probe(item, hint, { second, renderMs });
  }
  if (
    offered &&
    item.card.includes(hint.card) &&
    !item.card.includes(draft.card)
  )
    click(offered);
  const enabledHints = () =>
    buttons()
      .filter((b) => cameraNames.includes(b.textContent))
      .map(id);
  const explicit = [[], []];
  const selected = chosen();
  const displayed = chosen().map((x) => (x ? [x] : []));
  const slots = ["first", "second"];
  for (let step = 0; step < 2; step++) {
    const index = chosen().indexOf(null);
    if (index < 0 || applied) break;
    explicit[index] = enabledHints();
    const options = candidates();
    displayed[index] = options.map(id);
    const match = options.find((b) => item[slots[index]].includes(id(b)));
    if (!match) break;
    click(match);
  }
  // Report manual reach separately. Inspect enabled options, without treating
  // the whole catalogue as a recommendation or applying a map change.
  const tab = tabs.find((_, i) =>
    item.card.includes(Object.keys(cardNames)[i]),
  );
  if (tab) click(tab);
  const controls = selects();
  const manual =
    !!tab &&
    slots.every((key, i) =>
      item[key].includes("none")
        ? !controls[i]?.value
        : !!controls[i] &&
          [...controls[i].options].some(
            (o) => !o.disabled && item[key].includes(o.value),
          ),
    );
  return {
    cards,
    top,
    initial,
    displayed,
    manual,
    selected,
    explicit,
    condition,
    renderMs: primary.renderMs ?? renderMs,
    applied: applied?.places.map((p) => p.locationId),
    groups: draft.groups.map((g) => g.map((s) => s.locationId)),
  };
};
