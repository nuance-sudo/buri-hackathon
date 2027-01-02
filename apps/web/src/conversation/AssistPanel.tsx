import { HourPlot, WeekCharts, weeklyPair } from "./ComparisonCharts.js";
import { describePendingChoice, type PendingChoice } from "./assist-choice-state.js";
import { followEvent, type Topic } from "./event-dialogue.js";
import { EventFollowup } from "./EventFollowup.js";
import { EventInquiry } from "./EventInquiry.js";
import { EventAnswer, useEventFlow } from "./EventFlow.js";
import { eventIntent, namesEvent, venueFor } from "./event-query.js";
import { MapDates } from "./map-events.js";
import { useContext, useEffect, useMemo, useRef, useState, useLayoutEffect, type ReactNode, type RefObject } from "react";
import type { Location } from "../../../../src/contracts/models.js";
import { cardNames, type Card, type Suggestion } from "../../../../src/conversation/assist.js";
import { shiftDate } from "../../../../src/conversation/calendar.js";
import { firstObservationHour } from "../../../../src/conversation/time.js";
import { continuePhrase, interpretDraft, nameOf, needsLayout } from "./assist-draft.js";
import { readTools, rangeMode } from "./read-tools.js";
import {
  hasSearchableTerms,
  reconcileEventSelection,
  reconcileSiteSelection,
  searchAssist,
  useSearchAssistIndex,
  type SearchSuggestion,
} from "./search-assist.js";
import { SearchSuggestions } from "./SearchSuggestions.js";
import { selectHour, type SharedSelection as Plan } from "./selection-state.js";
import { labels, type DemoData } from "./snapshot.js";
import { AssistInsight } from "./AssistInsight.js";
import { AssistTimePicker, timeTitle } from "./AssistTimePicker.js";
import { HeaderDate } from "./HeaderDate.js";
import { AssistFilters, dailyValues, DailyReadings, dateTitle, type Picker } from "./AssistFilters.js";
import { onDay, selectedDays } from "./assist-calendar.js";
import { useAssistLayout, type ChooseLayout } from "./use-assist-layout.js";
import { useVoice } from "./use-voice.js";
import styles from "./assist.css?inline";


type Answer = { title?: string; body: string; advice?: string; facts?: string[]; provider?: string };
type Props = {
  data: DemoData; plan: Plan; busy: boolean; error?: string;
  calendarSeed?: Plan;
  consumeSeed?(): void;
  chooseCalendar?(next:Plan): void;
  recording?: ReactNode;
  layout?: ChooseLayout;
  // The offline evaluation harness can replay historical request policies.
  requestWhen?: typeof needsLayout;
  onResult?(revision: number, answer: string): void;
  onInsight?(question: string | undefined, route: string, result: {answer:string; routes:string[]; comparisonDates?:string[]}): void;
  apply(next: Plan, requestRoute?: string, applied?: () => void, question?: string): void;
  day(date: string, forecast?: boolean): void;
  replayHint?: Suggestion;
  analyze?: (op: "best" | "explain", done: (a: Answer) => void) => void;
  cancel(): void; close(): void; chat?(): void; clear(): void;
  actions: RefObject<{ pick(site: Location): boolean; escape(): boolean } | null>;
};
const fmt = (v: number | null) => v == null ? "欠測" : v.toLocaleString("ja-JP");
const badge = (i: number) => <b className="as-letter" data-b={!!i}>{i ? "B" : "A"}</b>;
const hoursOf = (plan: Plan) => {
  const start = firstObservationHour(plan.date);
  return Array.from({ length: 24 - start }, (_, i) => start + i);
};
const timeLabel = (p: Plan) => rangeMode(p) ? p.from + "〜" + p.to + "時台 " + (p.metric === "mean" ? "平均" : "合計") : p.hour + "時台";
const metricUnit = (p: Plan) => p.metric === "mean" ? "件/時" : "件";

const ageLabel = (p: Plan) => p.age === null ? "全体" : "推定" + labels[p.age];

const samples = ["マルート前を前日と比較", "マルート前と駅の北側を比較", "総曲輪の若い人の人通り", "マルート前の午後", "何時が一番多い？", "明日の富山駅の人通り"];

type Edits = { date?: Pick<Plan,"date"|"forecast"|"assistDates"|"assistEvent">; card?: Card; age?: number | null; time?: string; places?: (Location | undefined)[] };
function withTime(p: Plan, value: string): Plan {
  const [from, to] = value.split("-").map(Number);
  if (to == null) return { ...selectHour(p, from), from: firstObservationHour(p.date), to: 23 };
  return { ...p, metric: "sum", hour: from, from, to, slots: undefined, baseline: undefined };
}
const ageOptions = <><option value="">全体</option>{labels.map((label,i) => <option key={i} value={i}>{label}</option>)}</>;
const toAge = (s: string) => s === "" ? null : Number(s);

export function AssistPanel({ calendarSeed,consumeSeed,chooseCalendar,data, plan, busy, error, actions, apply, day, replayHint: hint, analyze, cancel, close, chat, clear, recording, layout, requestWhen = needsLayout, onResult, onInsight }: Props) {
  const [typed, setText] = useState("");
  const [composition, setComposition] = useState<string>();
  const [typing, setEditing] = useState(false);
  const [edits, set] = useState<Edits>({});
  const [answer, setAnswer] = useState<Answer>();
  const [chosenPicker,setPicker] = useState<Picker | "date-preview">();
  const [lastInput,setLastInput] = useState<{text:string;revision:number}>();
  const ghost = lastInput?.revision === plan.revision ? lastInput.text : "";
  const [editingSlot,setEditingSlot] = useState<number>();
  const [target,setTarget] = useState<number>();
  const [pendingFilters,setPendingFilters] = useState<Plan>();
  useLayoutEffect(()=>{
    if (!calendarSeed) return;
    setPendingFilters(calendarSeed);
    setEditing(true);
    set({card:"single",time:calendarSeed.from+"-"+calendarSeed.to});
    consumeSeed?.();
  },[calendarSeed,consumeSeed]);
  const [auto,setAuto] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const settled = useRef(false);
  const [phrases, setPhrases] = useState<string[]>([]);
  const { sites, calendar } = data;
  const context = pendingFilters ?? plan;
  const ai = useAssistLayout(layout,context);
  const voice = useVoice(plan.revision, phrase => setPhrases(current => [...current, phrase]));
  // Keep the confirmed draft visible until its map update has settled.
  const partial = auto || busy || phrases.length ? "" : voice.partial;
  useLayoutEffect(() => {
    if (partial && input.current) input.current.scrollLeft = input.current.scrollWidth;
  },[partial]);
  const speaking = !!voice.phase;
  const unconfirmed = !!partial;
  const text = partial ? continuePhrase(ghost,(typed + partial).slice(0,160)) : typed;
  const editing = typing || !!partial;
  const overrides: Edits = partial ? {} : edits;
  const { rows, date: mapDate, nearbyRequest, dialogue } = useContext(MapDates);
  const searchIndex = useSearchAssistIndex(rows, sites);
  const [searchNotice, setSearchNotice] = useState<string>();
  const fallback=useRef<{revision:number; topic:Topic} | undefined>(undefined);
  const memory=dialogue ?? fallback;
  const [turn,setTurn]=useState<{
    revision:number; topic?:Topic; chosen?:Topic; id:number;
    source?:"search";
  }>({revision:plan.revision,id:0});
  const remember=(topic:Topic)=>{ memory.current={revision:plan.revision,topic}; };
  const lastFlow=useRef<ReturnType<typeof useEventFlow>["current"]>(undefined);
  function resolve(value:string,topic?:Topic) {
    if (!hint && value) return followEvent(value,topic,lastFlow.current,rows,calendar,plan.date,sites);
  }
  const follow=editing && turn.revision===plan.revision ? turn.chosen ?? resolve(text,turn.topic) : undefined;
  const selectedSearchEvent = editing && turn.revision===plan.revision && turn.source==="search" && turn.chosen?.action==="list";
  useLayoutEffect(()=>{
    if (follow && (!follow.issue || follow.issue.includes("対象日")) && !unconfirmed && composition===undefined) remember(follow);
  },[text,turn,composition,unconfirmed]);

  useEffect(()=>{
    if (nearbyRequest?.current) {
      nearbyRequest.current=false;
      type("その会場の近くの人通りは？");
    }
  },[nearbyRequest]);
  const local = interpretDraft(text,context,sites,calendar);
  const flow = useEventFlow(data,rows,plan,editing && !follow ? text : "",!hint,
    editing && auto && !busy && !error && !unconfirmed && composition===undefined && !local.incomplete,apply);
  useLayoutEffect(()=>{lastFlow.current=flow.current;},[plan.revision,flow.current]);
  const venue = editing ? venueFor(text,rows) : undefined;
  const intent = follow ? "search" : editing && !flow.draft && eventIntent(text,rows,calendar.today);
  const assess = ai.on && import.meta.env.VITE_ASSIST_ANSWERABILITY === "true";
  const followUp = assess && ai.activeTurn?.context.followUp;
  const review = followUp ? "analysis" : assess ? local.review : undefined;
  const isSearchEligible = (draftObj: typeof local, isFollowUp: boolean) =>
    !hint &&
    !draftObj.comparePrior &&
    !draftObj.eventPeriod &&
    !draftObj.issue &&
    !isFollowUp &&
    draftObj.review !== "analysis" &&
    draftObj.review !== "unsupported" &&
    draftObj.review !== "time" &&
    draftObj.named === 0 &&
    (draftObj.card === "single" || draftObj.card === "compare");
  const canSearch =
    editing &&
    !flow.draft &&
    (!intent || (intent==="search" && !venue && !namesEvent(text,rows,calendar.today))) &&
    !follow &&
    !unconfirmed &&
    composition === undefined &&
    !overrides.places?.some(Boolean) &&
    !overrides.card &&
    isSearchEligible(local, !!followUp);
  const searchResults = useMemo(
    () => (canSearch ? searchAssist(searchIndex, text, calendar, mapDate ?? context.date) : []),
    [canSearch, searchIndex, text, calendar, mapDate, context.date],
  );
  const inquiry = searchResults.length ? false : intent;
  const deciding = !flow.draft && !inquiry && !unconfirmed && ai.on && ai.active;
  const decision = deciding ? ai.reply : undefined;
  const waiting = deciding && (ai.sending || !!ai.failure);
  const holdingAi = deciding && ai.scheduled;
  useEffect(() => {
    if (searchResults.length > 0 && ai.active) ai.reset();
  }, [searchResults.length, ai.active]);
  const showNoMatch =
    canSearch &&
    !decision &&
    !searchResults.length &&
    !local.incomplete &&
    !inquiry &&
    hasSearchableTerms(text);
  const draft = decision ? interpretDraft(text, context, sites, calendar, decision) : local;
  const rangeFragment = draft.hasDate && !draft.issue && !draft.plan.forecast &&
    /(?:日|\d)[〜~−–—-]$|(?:日|\d)から$/.test(text.trim());
  const rangeStart = rangeFragment && !overrides.date ? draft.plan.date : undefined;
  const outcome = decision?.answerability;
  const unsupported = review === "unsupported" || outcome === "unsupported" || decision?.readiness === "unsupported";
  const generated = decision?.generation;
  // An ordinary clarification must keep its interactive controls on a second
  // clarification, rate limit or provider failure. Never apply an analysis as a map edit.
  const prompt = outcome === "clarify" && review !== "analysis" && generated &&
    ("error" in generated || generated.plan.operation === "clarify") ? generated : undefined;
  const generation = !unsupported && !prompt ? generated : undefined;
  const analysis = review === "analysis" || outcome === "reasoning" || !!generation;
  const reviewHold = assess && (analysis || unsupported);
  const timePicker = !reviewHold && (review === "time" || draft.askTime ||
    (decision?.showTime === "show" && !draft.timeGiven && draft.card !== "peak"));
  const picker = inquiry || flow.draft ? undefined : partial ? (timePicker ? "time" : draft.picker)
    : chosenPicker==="date-preview" ? "date" : chosenPicker;
  function suggestPicker(next:Picker | undefined) {
    setPicker(next==="date" ? "date-preview" : next);
  }
  useLayoutEffect(() => {
    if (decision) suggestPicker(timePicker ? "time" : draft.picker);
  },[decision,draft.picker,timePicker]);
  const replacing = editingSlot === undefined && draft.replace && !overrides.card;
  const card = overrides.card ?? (replacing ? "compare" : draft.card);
  const rank = card === "rank";
  const count = rank ? 0 : card === "compare" ? 2 : 1;
  const needsTarget = replacing && target === undefined;
  const groups = editingSlot !== undefined
    ? plan.places.map((site,i) => editingSlot === i ? (draft.groups[0] ?? []) : [site])
    : replacing ? plan.places.map((site,i) => target === i ? draft.groups[0] : [site]) : draft.groups;
  const places = Array.from({ length: count }, (_, i) => overrides.places?.[i] ??
    (groups[i]?.length === 1 ? groups[i][0] : undefined));
  // A uniquely matched alias can still be ambiguous in the whole sentence.
  if (decision?.showLocation === "ask" && places.length && places.every(Boolean) &&
      !needsTarget && target === undefined && !overrides.places?.some(Boolean))
    places[places.length-1] = undefined;
  const slot = places.findIndex(p => !p);
  const age = overrides.age === undefined ? draft.plan.age : overrides.age;
  const base = overrides.date ? onDay(draft.plan,overrides.date.date,overrides.date.assistDates ?? [],overrides.date.forecast,overrides.date.assistEvent ?? "") : draft.plan;
  const issue = overrides.date ? draft.nonDateIssue : draft.issue;
  const p = { ...(overrides.time ? withTime(base, overrides.time) : base), age };
  const multiple = selectedDays(p).length > 1;
  const askDate = !!decision && !overrides.date && (decision.showCalendar === "ask" ||
    (decision.showCalendar === "show" && !draft.hasDate) || (decision.multiDay === "yes" && !multiple));
  const askAge = (draft.askAge || (!!decision && !draft.ageGiven &&
    (decision.showAge === "show" || decision.showGender === "show"))) && overrides.age === undefined;
  const askTime = timePicker && !overrides.time;
  const uncertain = !!decision && !overrides.card && (decision.card === "none" ||
    ((outcome === "clarify" || (decision.readiness === "select" && !(draft.preset && decision.showTime === "ask"))) &&
      !askDate && !askAge && !askTime && !needsTarget && target === undefined && slot < 0 &&
      !overrides.places && overrides.age === undefined && !overrides.time && !overrides.date));
  const conflict = !!decision && !overrides.card && ((draft.named >= 2 && card !== "compare") ||
    (card === "rank" && (draft.named > 0 || decision.showLocation === "ask")));
  // Users can resolve an AI "partial" by explicit choices, never by a timer alone.
  const partialInput = decision?.readiness === "partial" && !rangeFragment &&
    (slot < 0 && !askAge && !askTime && !askDate && !overrides.places?.some(Boolean) &&
      overrides.age === undefined && !overrides.time && !overrides.date);
  const blocked = waiting || holdingAi || unsupported || analysis || partialInput || uncertain ||
    conflict || (!!decision && draft.incomplete && !overrides.places && !rangeFragment);
  const problem = (unsupported ? "このデータで調べられるのは観測地点の延べ通過数です。" : "") ||
    (analysis && (!issue || local.weeklyComparison || (!overrides.date && !!draft.previousActual))
      ? ai.responses ? "この質問には追加の集計や分析が必要です。地図の条件は変更していません。"
        : "追加分析は休止中です。地点や時間帯を指定すると、通過数を確認できます。"
      : "") ||
    (multiple && (rank || card === "peak") ? "複数日は1〜2地点の通過数を比較できます。" : "") ||
    issue || (p.forecast && (askAge || age !== null) ? "予測は全体のみです。属性を全体に変更してください。" : "");
  const previousActual = !overrides.date && draft.previousActual && problem === draft.issue
    ? draft.previousActual : undefined;
  // Inline clarifications keep the controls mounted instead of rendering AssistInsight.
  const promptText = !prompt ? "" : "plan" in prompt ? prompt.plan.text :
    prompt.error === "limit" ? "追加分析の上限に達しました。条件を選んでください。" :
      "追加分析を取得できませんでした。条件を選んでください。";
  const generationError = generation && "error" in generation
    ? generation.error === "limit" ? "本日の追加分析の利用枠に達しました。"
      : "追加分析を取得できませんでした。地図の条件は変更していません。" : "";
  const inlineAnswer = promptText || generationError || (reviewHold && !generation ? problem : "");
  const reported = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!editing || !decision || !ai.route || !inlineAnswer || reported.current === ai.route) return;
    reported.current = ai.route;
    const failed = generated && "error" in generated;
    onInsight?.(failed ? undefined : text,ai.route,{
      answer:inlineAnswer, routes:failed ? ["status:error","generation:"+generated.error]
        : ["operation:"+(unsupported ? "unsupported" : "clarify")],
    });
  },[editing,decision,ai.route,inlineAnswer,onInsight,text,unsupported,generated]);
  const ready = !blocked && !rangeStart && !askDate && !needsTarget && !problem && !askAge && !askTime;
  const used = places.filter((s): s is Location => !!s);
  const canShow = !flow.draft && !inquiry && ready && used.length === count && new Set(used).size === count;
  const active = plan.view !== "home" && !plan.areaIds && !plan.all && !plan.slots;
  // Keep the actual input mounted across map updates, including an IME session.
  // Reset before the parent measures the dock for map framing.
  const [revision,setRevision] = useState(plan.revision);
  if (revision !== plan.revision) {
    setRevision(plan.revision); setPendingFilters(undefined); setEditingSlot(undefined);
    setText(""); setEditing(false); set({}); setTarget(undefined);
    setAnswer(undefined); setAuto(false); setSearchNotice(undefined);
    if (plan.view === "home") { setLastInput(undefined); setPicker(undefined); }
  }
  function edit(patch: Edits) { ai.reset(); cancel(); settled.current = false; setAuto(true); set(old => ({ ...old, ...patch })); }
  function route(value: string, next: typeof local, topic?:Topic) {
    if (resolve(value,topic)) { ai.reset(); setPicker(undefined); return; }
    if (flow.interpret(value) || eventIntent(value,rows,calendar.today)) { ai.reset(); setPicker(undefined); return; }
    const nextFollowUp = assess && ai.turn(value).context.followUp;
    const found = isSearchEligible(next, !!nextFollowUp)
      ? searchAssist(searchIndex, value, calendar, mapDate ?? context.date)
      : [];
    if (found.length || (next.named && next.groups.some(group=>group.length>1))) {
      ai.reset(); setPicker(undefined); return;
    }
    if (ai.on && !next.incomplete && (nextFollowUp || requestWhen(value,next,assess) ||
        (next.filtersOnly && isSearchEligible(next,false) && hasSearchableTerms(value)))) {
      ai.request(value,assess); setPicker(undefined);
    } else {
      ai.reset(); suggestPicker(next.askTime ? "time" : next.picker);
    }
  }
  function type(raw: string, pickedDay = false) {
    settled.current = false;
    setSearchNotice(undefined);
    const value = continuePhrase(ghost,raw);
    const sameInput=!!text && !!value && (value.startsWith(text) || text.startsWith(value));
    const previous=sameInput && !turn.chosen ? turn.topic :
      memory.current?.revision===plan.revision ? memory.current.topic : undefined;
    setTurn(old=>({revision:plan.revision,id:old.id+1,topic:previous}));
    if (!value) { flow.reset(); setPendingFilters(undefined); setEditingSlot(undefined); }
    setComposition(undefined);
    setLastInput(undefined); setTarget(undefined); setAuto(!!value.trim());
    cancel(); setText(value); setEditing(!!value.trim()); setAnswer(undefined);
    // Preserve a hand-picked camera while its phrase stays unchanged.
    const next = interpretDraft(value, context, sites, calendar);
    if (editingSlot !== undefined && next.groups.length > 1) setEditingSlot(undefined);
    if (pickedDay) { flow.chooseDate(value); ai.reset(); setPicker(undefined); }
    else route(value,next,previous);
    const continuing = value.trim() && (!text || value.startsWith(text) || text.startsWith(value));
    set(old => ({
      ...(continuing && next.plan.date === draft.plan.date && next.previousActual === draft.previousActual &&
        next.hasDate === draft.hasDate && next.comparePrior === draft.comparePrior &&
        next.eventPeriod === draft.eventPeriod && next.issue === draft.issue && {date:old.date}),
      ...(continuing && next.card === draft.card && {card:old.card}),
      ...(continuing && next.askAge === draft.askAge && next.plan.age === draft.plan.age && {age:old.age}),
      ...(continuing && (!assess || next.review === local.review) && next.askTime === draft.askTime && timeLabel(next.plan) === timeLabel(draft.plan) && {time:old.time}),
      places: old.places?.map((site,i) => {
        if (!value.trim()) return undefined;
        const group = draft.groups[i];
        if (continuing && !group && !next.groups[i]) return site;
        return group && site && group.includes(site) && group.map(s => s.locationId).join() === next.groups[i]?.map(s => s.locationId).join()
          ? site : undefined;
      }),
    }));
  }
  function show(chosen: Location[], last: Edits = {}, automatic = false, explicitChoice = false) {
    const changed = last.date ? onDay(p,last.date.date,last.date.assistDates ?? [],last.date.forecast,last.date.assistEvent ?? "") : p;
    const next = last.time ? withTime(changed,last.time) : changed;
    const adjusted = last.age === undefined ? next : { ...next, age:last.age };
    const isBlocked = explicitChoice
      ? (unsupported || analysis || conflict)
      : blocked;
    if (unconfirmed || isBlocked || ((askDate || rangeStart) && !last.date) || composing.current || needsTarget || (selectedDays(adjusted).length > 1 && (rank || card === "peak")) ||
        (last.date ? draft.nonDateIssue : issue) || (adjusted.forecast && adjusted.age !== null) || (askAge && last.age === undefined) ||
        (askTime && !last.time) || chosen.length !== count || new Set(chosen).size !== count) return;
    const routeTag = decision ? ai.route : undefined;
    if (!decision) ai.reset();
    settled.current = true;
    setAuto(false);
    apply({ ...adjusted, places: chosen, view: rank ? "rank" : count === 2 ? "compare" : "chart",
      metric: card === "peak" ? "peak" : adjusted.metric }, routeTag, () => {
        setLastInput(automatic && !last.date && last.age === undefined
          ? {text,revision:plan.revision+1} : undefined);
        if (!automatic) setPicker(undefined);
        input.current?.focus({preventScroll:true});
      }, text.trim() ? text : undefined);
  }
  function selectSearchSuggestion(item: SearchSuggestion) {
    ai.reset();
    cancel();
    settled.current = true;
    setAuto(false);
    if (item.kind === "event") {
      const reconciled = reconcileEventSelection(item.event, rows, calendar, mapDate ?? context.date, text);
      if (reconciled.status === "missing") {
        setSearchNotice("最新の開催情報に該当する催しが見つかりませんでした。下の条件から手動で選べます。");
        return;
      }
      setSearchNotice(undefined);
      if (local.timeGiven || overrides.time) {
        reconciled.topic.from=p.metric==="hour" ? p.hour : p.from;
        reconciled.topic.to=p.metric==="hour" ? p.hour : p.to;
      }
      remember(reconciled.topic);
      setTurn(old => ({
        revision: plan.revision,
        id: old.id + 1,
        topic: reconciled.topic,
        chosen: reconciled.topic,
        source: "search",
      }));

      setEditing(true);
      setPicker(undefined);
      return;
    }
    const reconciled = reconcileSiteSelection(item.locationId, sites);
    if (reconciled.status === "missing") {
      setSearchNotice("最新の観測地点情報に該当する地点が見つかりませんでした。");
      return;
    }
    setSearchNotice(undefined);
    if (slot<0 && places.length>1) {
      setSearchNotice("変更する地点を下の A・B から選んでください。");
      return;
    }
    choose(reconciled.site, Math.max(slot,0));
  }
  // Never settle a partial/ambiguous phrase, a cancelled request or an IME conversion.
  const hold = !active && draft.filtersOnly && !used.length && ready && card === "single";
  const autoApply = !flow.draft && !inquiry && !unconfirmed && auto && !busy && !error && !hint && editing &&
    composition === undefined && !searchResults.length && !showNoMatch && !holdingAi && (canShow || hold) && draft.recognized &&
    (!draft.incomplete || !!(rangeFragment && overrides.date));
  useEffect(() => {
    if (!autoApply || composing.current) return;
    const timer = setTimeout(() => {
      if (settled.current || composing.current) return;
      settled.current = true;
      setAuto(false);
      if (hold) {
        // A date or age may come first. Never borrow the two home pins.
        ai.reset(); setPendingFilters(p); setLastInput(overrides.date ? undefined : {text,revision}); setText(""); set({});
      } else show(used,{},true);
    }, decision && ai.at !== undefined ? Math.max(0,500-(performance.now()-ai.at)) : 500);
    return () => clearTimeout(timer);
  });
  // Feed each turn through the same input path after the preceding request or map edit.
  useEffect(() => {
    if (!phrases.length || busy || waiting || autoApply || composition !== undefined) return;
    setPhrases(current => current.slice(1));
    type((typed + phrases[0]).slice(0,160));
  });
  function cancelVoice() { setPhrases([]); voice.cancel(); }
  function resolveField(patch: Edits) {
    edit(patch);
    if (slot < 0 && (askAge || askTime)) show(used,patch);
  }
  function choose(site: Location, i: number) {
    if (i < 0 || used.includes(site)) return;
    ai.reset();
    const selected = places.slice();
    selected[i] = site;
    if (!problem && !askDate && !askTime && !askAge && (ready || holdingAi || waiting) && selected.every((s): s is Location => !!s)) show(selected, {}, false, true);
    else edit({ places: selected });
  }
  useLayoutEffect(() => {
    actions.current = {
      pick(site) {
        if (flow.draft || inquiry || unconfirmed || (editing && reviewHold)) return true;
        if (!editing || slot < 0) return false;
        if (!composing.current) choose(site, slot);
        return true;
      },
      escape() {
        if (speaking) { cancelVoice(); return true; }
        if (!editing && !busy && !answer && !error && !picker) return false;
        type(""); return true;
      },
    };
    return () => { actions.current = null; };
  });

  const picks = groups[slot] ?? [];
  const suggested = sites.filter(s => s.locationId === (slot === 1 ? hint?.second : hint?.first));
  const matches = sites.filter(s => nameOf(s).includes(text.trim().split("と").at(-1)!));
  const popular = ["09","04","17","20"].flatMap(id => sites.filter(s => s.locationId === id));
  const options = [...new Set([...suggested, ...picks, ...matches, ...popular, ...sites])].filter(s => !used.includes(s));
  const editPlaces = (next: (Location | undefined)[]) => {
    type(""); setEditing(true);
    if (plan.places.length === next.length && next.some(Boolean)) setEditingSlot(next.findIndex(site=>!site));
    set({ card: next.length === 2 ? "compare" : "single", places: next, age: plan.age,
      time: rangeMode(plan) ? plan.from + "-" + plan.to : String(plan.hour) });
    input.current?.focus();
  };
  const preview = ready && (rank || used.length > 0) &&
    (p.forecast ? data.predictions.has(p.date) : data.days.has(p.date));
  // A timer must not take the picker away while the user is choosing endpoints.
  function pauseAuto() {
    ai.reset();
    settled.current = true;
    setAuto(false);
  }
  function closePicker() {
    setPicker(undefined);
    if (editing) { settled.current = false; setAuto(true); }
  }
  function toggle(kind:Picker) {
    if (picker===kind) { closePicker(); return; }
    pauseAuto(); setPicker(kind);
  }
  function pickTime(time:string) {
    closePicker();
    if (!editing) apply(withTime(plan,time));
    else if (pendingFilters && !text && !used.length) setPendingFilters(withTime(p,time));
    else resolveField({time});
  }
  function approvePreviousActual() {
    if (!previousActual) return;
    const patch: Edits = { date: { date: previousActual, forecast: false } };
    setPicker(current => current === "date" || current === "date-preview" ? undefined : current);
    edit(patch);
    if (slot < 0) show(used, patch);
  }
  function pickFilter(next:Plan) {
    setLastInput(undefined);
    if (!editing) { apply(next); return; }
    if (pendingFilters && !text && !used.length) {
      setPendingFilters(next); set({}); return;
    }
    const {date,forecast,assistDates,assistEvent} = next;
    const patch = picker === "age" ? {age:next.age} : {date:{date,forecast,assistDates,assistEvent}};
    edit(patch);
    if (slot < 0) show(used,patch,true);
  }
  // In-period navigation edits the same confirmed comparison as a typed date.
  function changeDay(date:string, forecast = !calendar.observed.has(date) && calendar.predicted.has(date)) {
    if (!editing && !forecast && flow.current?.days.length === 1 && flow.interpret(date)) {
      type(date);
    } else day(date,forecast);
  }
  const [eventHeading, setEventHeading] = useState<string>();
  const eventPanel = inquiry || (follow && (follow.issue || follow.action !== "list"));
  const pending: PendingChoice | null = !editing || unconfirmed || busy ? null
    : flow.draft ? flow.draft.kind === "ask" && !flow.failure ? {kind:"event", heading:"開催日を選択"} : null
    : eventPanel ? eventHeading ? {kind:"event", heading:eventHeading} : null
    : generation || reviewHold || waiting || partialInput ? null
    : describePendingChoice({hasSearchResults:searchResults.length > 0, needsTarget, slot, askTime, askAge, askDate});
  const stage = editing ? "draft" : active ? "result" : "start";
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { body.current?.scrollTo(0,0); }, [stage, error, picker, pending?.kind, pending?.heading, slot]);
  return <section className="live-panel as-panel" aria-label="入力サポート" data-stage={stage}>
    <style>{styles}</style>
    <HeaderDate data={data} plan={plan} preview={editing ? p : plan} rangeStart={rangeStart}
      requested={picker==="date" && !waiting && !reviewHold}
      autoHideKey={chosenPicker==="date-preview" && !unconfirmed && !rangeStart && !askDate && !busy && !composition
        ? [text,p.date,plan.revision].join("/") : undefined}
      pause={()=>{pauseAuto();setPicker("date");}}
      dismiss={()=>setPicker(undefined)} day={changeDay}
      change={next=>editing ? pickFilter(next) : (chooseCalendar ?? apply)(next)}/>
    <header className={pending ? "as-pending" : undefined}>
      <h2 aria-live="polite">{pending ? pending.heading : generation && "plan" in generation ? "追加分析" : editing ? "プレビュー" : active ? "地図に表示中" : "人通りを調べる"}</h2>
      {pending && <span className="as-required">要選択</span>}
      {!pending && !flow.draft && !inquiry && !unconfirmed && editing && !layout && <small>条件がそろうと自動で反映</small>}
      {chat && <button onClick={chat}>会話に戻る</button>}
      {(active || editing) && <button onClick={() => { cancelVoice(); ai.reset(); ai.forget(); setSearchNotice(undefined); setTurn({revision:plan.revision,id:0}); memory.current=undefined; clear(); }}>クリア</button>}
      <button className="lp-close" aria-label="閉じる" onClick={close}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m5 9 7 7 7-7"/></svg>
      </button>
    </header>
    {!flow.draft && !inquiry && layout && <small className="as-disclosure">端末で判断できないときは入力文と表示の種類をAIに自動送信（1回1枠）
      {assess && ai.responses && "。追加分析では選択条件と直前の集計方法・条件も送信します。"}</small>}
    {(speaking || voice.error) && <div className="as-voice-status">
      <span role="status">{voice.phase === "loading" ? `端末で音声入力を準備中…（初回約${import.meta.env.VITE_VOICE_MODE === "v1" ? 31 : 30} MB）`
        : voice.phase === "permission" ? "マイクの許可を確認中…"
        : voice.phase === "listening" ? "聞き取り中 · 話すたびに反映"
        : voice.phase === "finishing" ? "音声を確認中…" : voice.error}</span>
      <button type="button" onClick={speaking ? cancelVoice : voice.dismiss}>{speaking ? "取り消す" : "閉じる"}</button>
    </div>}
    <div className="as-input">
      <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M15 15l6 6"/></svg>
      <input ref={input} readOnly={speaking} value={composition ?? text} maxLength={160} aria-label="人通りを調べる"
        placeholder={ghost || (active && !editing ? "条件を追加・変更　例　前日、30代" : "例　マルート前と北口の20代")}
        onCompositionStart={() => { composing.current = true; ai.reset(); setComposition(text); cancel(); }}
        onCompositionEnd={e => { composing.current = false; type(e.currentTarget.value); }}
        onChange={e => {
          const isComposing = composing.current || !!(e.nativeEvent as InputEvent | undefined)?.isComposing;
          if (isComposing) { ai.reset(); cancel(); setComposition(e.target.value); }
          else type(e.target.value);
        }}
        onKeyDown={e => {
          if (speaking) {
            if (e.key === "Escape") cancelVoice();
            return;
          }
          if (pending?.kind === "search" && e.key === "ArrowDown" && !composing.current && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            body.current?.querySelector<HTMLButtonElement>('[aria-label="検索候補"] button:enabled')?.focus();
            return;
          }
          if (e.key === "Backspace" && !text && ghost && !composing.current) {
            e.preventDefault(); type(ghost); setAuto(false); return;
          }
          if (e.key === "Enter" && !busy && editing && canShow &&
          !composing.current && !e.nativeEvent.isComposing && e.keyCode !== 229) show(used); }}/>
      {import.meta.env.VITE_VOICE_READY && <button type="button" className="as-mic"
        aria-label={speaking ? "音声入力を終了" : "音声入力を開始"}
        title={speaking ? "音声入力を終了" : "音声入力（端末で文字起こし）"}
        aria-pressed={speaking}
        disabled={speaking ? voice.phase !== "listening" : busy || (waiting && !ai.failure) || composition !== undefined || typed.length >= 160}
        onClick={() => {
          if (speaking) { voice.finish(); return; }
          ai.reset();
          settled.current = true;
          setAuto(false);
          cancel();
          voice.start();
        }}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          {speaking ? <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/> :
            <><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3"/></>}
        </svg>
      </button>}
      {!unconfirmed && editing && <button aria-label="入力を取り消す" onClick={() => type("")}>×</button>}
      {!flow.draft && !inquiry && !unconfirmed && editing && !waiting && !reviewHold && slot < 0 && <button className="lp-apply" title={cardNames[card]+"を見る"}
        disabled={!canShow || busy || composition !== undefined} onClick={() => show(used)}>地図に表示</button>}
    </div>
    <div ref={body} className="lp-body" inert={unconfirmed}>
      {recording}
      {waiting && <div className="as-status" role="status">
        {ai.failure ? <>{ai.failure} <button onClick={() => ai.request(text,assess,0)}>再試行</button></> : "入力に合う表示を選んでいます…"}
      </div>}
      {error && <p className="as-warn" role="alert">{error}</p>}
      {busy && <div className="lp-row" role="status">読み込み中…<button onClick={()=>{if (flow.draft) type(""); else {setAuto(false);cancel();}}}>中止</button></div>}
      {editing && prompt && <p className="as-label" role="status">{promptText}</p>}
      {!editing && flow.current && <EventAnswer s={flow.current} data={data}/>}
      <div className="as-filters">
        {!waiting && !reviewHold && picker && picker!=="date" && (editing || active) &&
          <div className="as-picker-host" onClickCapture={pauseAuto} onPointerDownCapture={pauseAuto} onFocusCapture={pauseAuto} onKeyDownCapture={pauseAuto}>
            {picker==="time"
              ? <AssistTimePicker key={text} p={editing ? p : plan} ask={editing && askTime} choose={pickTime} close={closePicker}/>
              : <AssistFilters data={data} key={picker} picker={picker} p={editing ? p : plan} calendar={calendar}
                  rangeStart={rangeStart} change={pickFilter} close={closePicker}/>}
          </div>}
        {!editing && active && !weeklyPair(plan) && <DailyReadings p={plan} data={data} change={next=>{setPicker(undefined); apply(next);}}/>}
      </div>
      {flow.draft ? flow.failure ? <p role="alert">{flow.failure}</p> :
        ["ask","purpose","unique","cause"].includes(flow.draft.kind) ?
          <EventAnswer s={flow.draft} data={data} select={date=>type(date,true)}/> :
          !error && !busy && auto && <p role="status">実測を確認中…</p> :
      follow && (follow.issue || follow.action!=="list") ? <EventFollowup setHeading={setEventHeading} key={turn.id} topic={follow} data={data}
        plan={plan} active={auto && !unconfirmed && composition===undefined && !busy && !error && !local.incomplete}
        commit={flow.click}
        select={chosen=>{cancel();remember(chosen);setTurn(old=>({...old,id:old.id+1,chosen}));}}/>
      : inquiry ? <EventInquiry setHeading={setEventHeading} selected={selectedSearchEvent ? turn.chosen : follow?.scope.eventId ? follow : undefined} key={text} remember={!unconfirmed && composition===undefined ? remember : undefined}
        text={follow?.day ? [follow.day,follow.scope.venue ?? follow.scope.event ?? (follow.scope.region==="2"?"総曲輪":follow.scope.region==="1"?"富山駅":""),"のイベント"].join(" ") : text} data={data} base={context} draft={selectedSearchEvent ? {...local,plan:p,timeGiven:local.timeGiven || !!overrides.time} : local}
        focus={follow?.scope.venue ? {kind:"venue",name:follow.scope.venue} : venue} onPassages={flow.click} intent={inquiry}
        busy={busy} apply={next=>apply(next)}/> : editing && generation ? ("plan" in generation
        ? <AssistInsight key={ai.route} data={data} context={ai.activeTurn?.selection ?? context} text={ai.activeTurn?.text ?? text} plan={generation.plan}
            expected={ai.activeTurn?.expected} remember={ai.remember}
            onDisplay={result => { if (ai.route) onInsight?.(text,ai.route,result); }}/>
        : <p className="as-warn" role="status">{generationError}</p>)
      : editing && reviewHold ? <p className="as-warn" role="status">{problem}</p> : editing ? <>
        <SearchSuggestions
          results={searchResults}
          busy={busy}
          notice={searchNotice}
          noMatch={showNoMatch && !waiting && !holdingAi}
          onSelect={selectSearchSuggestion}
        />
        {partialInput && <p className="as-label">続きを入力してください</p>}
        {(uncertain || conflict) && !unsupported && <p className="as-label">地点名や「ピーク」「順位」など、知りたい内容を入力してください</p>}
        {askDate && <p className="as-label">日付を選んでください</p>}
        <div className={searchResults.length ? "as-builder as-muted" : "as-builder"}>
          <div className="as-fields">
            {needsTarget && <div className="as-options as-needed">どちらを変更しますか？
              {plan.places.map((site,i)=><button key={site.locationId} onClick={()=>{ ai.reset(); setTarget(i); }}>{i ? "B" : "A"} を変更 · {nameOf(site)}</button>)}
              <button onClick={()=>edit({card:"single"})}>この地点だけ</button>
            </div>}
            {problem && <p className="as-warn">{problem}</p>}
            {previousActual && <div className="as-options">
              <button type="button" disabled={busy || composition !== undefined} onClick={approvePreviousActual}>表示する</button>
              <button type="button" onClick={() => type("")}>キャンセル</button>
            </div>}
            {!rank && <div className="as-pair">{places.map((site,i) =>
              <label key={i} className={!site ? "as-needed" : undefined}>{badge(i)}<select aria-label={"地点" + (i ? "B" : "A")} value={site?.locationId ?? ""}
                onChange={e => choose(sites.find(s => s.locationId === e.target.value)!, i)}>
                <option value="" disabled>地点を選択</option>
                {sites.map(s => <option key={s.locationId} value={s.locationId} disabled={used.includes(s) && site !== s}>{nameOf(s)}</option>)}
              </select></label>)}</div>}
            {slot >= 0 && <><p className="as-label">{count === 2 ? (slot ? "比較する地点B" : "地点A") : "観測地点"}を下のボタンか地図から選んでください</p>
              <div className={pending?.kind === "site" ? "as-options as-site-buttons as-needed" : "as-options as-site-buttons"}>{options.slice(0, picks.length || 4).map(s =>
                <button type="button" key={s.locationId} onClick={() => choose(s,slot)}>{nameOf(s)}</button>)}</div></>}
          </div>
          <div className="as-details">
            {askAge && <p className="as-label">年代か性別を1つ選択</p>}
            <div className="as-controls">
              <button className={askDate ? "as-filter as-needed" : "as-filter"} aria-controls="map-date-picker" aria-label="入力の日付" aria-expanded={picker==="date"} onClick={()=>toggle("date")}>{dateTitle(p)}</button>
              <button className={askTime ? "as-filter as-time as-needed" : "as-filter as-time"} aria-label="入力の時間帯" aria-expanded={picker==="time"} onClick={()=>toggle("time")}>
                {askTime ? "時間帯を選択" : timeTitle(p)}
              </button>
              <button className="as-filter" aria-expanded={picker==="age"} onClick={()=>toggle("age")}>年代</button>
              <select className={askAge ? "as-needed" : undefined} aria-label="入力の属性" value={askAge ? "?" : age ?? ""} onChange={e => resolveField({age:toAge(e.target.value)})}>
                {askAge && <option value="?" disabled>属性</option>}{ageOptions}
              </select>
            </div>
            {preview && <DraftReadout {...{data,p,places,card}}/>}
          </div>
        </div>
        {hint && <div className="as-ai">
          <div className="as-options">{hint.card !== "none" && <button onClick={() => edit({card:hint.card as Card})}>{cardNames[hint.card]}</button>}
            {sites.filter(s => [hint.first,hint.second].includes(s.locationId)).map(s =>
              <button key={s.locationId} disabled={used.includes(s) || slot < 0} onClick={() => choose(s,slot)}>{nameOf(s)}</button>)}
            {hint.card === "none" && hint.first === "none" && hint.second === "none" && "該当する候補なし"}</div>
        </div>}
      </> : active ? <>
        <div className="as-summary"><Results {...{data,plan,apply,day:changeDay,editPlaces,picker,toggle,onResult}} /></div>
        {selectedDays(plan).length === 1 && !plan.forecast && analyze && plan.view !== "rank" && plan.metric !== "peak" &&
          <div className="as-ai"><b>詳しく調べる</b> <small>{data.synthetic ? "合成データ" : "AI利用枠を使用"}</small>
            <div className="as-options">{(["explain","best"] as const).map(op => <button key={op} disabled={busy}
              onClick={() => {setAnswer(undefined); analyze(op,setAnswer);}}>{op === "best" ? "出店の候補時間" : "前週との差を分析"}</button>)}</div>
            {answer && <div role="status"><small>{answer.provider}</small><h3>{answer.title}</h3><p>{answer.body}</p>
              {answer.facts?.map((f,i) => <p key={i}>{f}</p>)}<p>{answer.advice}</p></div>}
          </div>}
      </> : <>
        <div className="as-samples">
          <button onClick={() => editPlaces([undefined,undefined])}>地図から2地点を選ぶ</button>
          <button onClick={() => { editPlaces([undefined]); set({card:"single",time:"5-23"}); toggle("date"); }}>天気・イベントから選ぶ</button>
          {samples.map(s => <button key={s} onClick={() => {type(s);input.current?.focus();}}>{s}<span>↗</span></button>)}
        </div>
      </>}
    </div>
  </section>;
}

// Only use local readings. Unloaded days wait for explicit confirmation.
function DraftReadout({data,p,places,card}: {
  data: DemoData; p: Plan; places: (Location | undefined)[]; card: Card;
}) {
  const {read, peak, comparePlaces} = readTools(data);
  const ranked = card === "rank";
  const first = places[0];
  const best = card === "peak" && first ? peak({...p, places:[first]}) : undefined;
  const rows = ranked ? comparePlaces(p).slice(0,3) : places;
  const values = rows.map(site => {
    if (!site) return undefined;
    if (card !== "peak") return read(p,site);
    return best === undefined ? null : read(p,site,best);
  });
  const max = Math.max(1, ...values.map(v => v ?? 0));
  const label = card === "peak" ? best === undefined ? "ピークを算出できません" : "ピーク " + best + "時台"
    : (ranked ? "上位3地点 · " : "") + timeLabel(p);
  return <div className="as-preview" role="status">
    <small>{label} · 延べ通過数{data.synthetic && "（合成）"}</small>
    {rows.map((s,i) => {
      const value = values[i];
      return <div className={s ? "as-reading" : "as-reading as-needed"} key={i}>
        {ranked ? <b>{i+1}位</b> : badge(i)}
        <span>{s ? nameOf(s) : "選択待ち"}</span>
        <i aria-hidden="true"><i style={{width: (values[i] ?? 0)/max*100+"%", background:!ranked && i ? "var(--as-b)" : "var(--ac)"}}/></i>
        <b>{value === undefined ? "—" : value === null ? "欠測" : fmt(value)+(card === "peak" ? "件" : metricUnit(p))}</b>
      </div>;
    })}
    {!rows.length && "集計できる地点なし"}
  </div>;
}

type ResultProps = Pick<Props,"plan"|"data"|"apply"|"day"|"onResult"> & {picker?:Picker; toggle(kind:Picker):void; editPlaces(s: (Location|undefined)[]): void};
function Results({ plan: p, data, apply, day, editPlaces, picker, toggle, onResult }: ResultProps) {
  const { read, comparePlaces } = readTools(data);
  const ranked = p.view === "rank";
  const sites = ranked ? comparePlaces(p).slice(0,5) : p.places;
  const values = sites.map(s => read(p,s));
  const [a,b] = values;
  const max = Math.max(1,...values.map(v => v ?? 0));
  const unit = metricUnit(p);
  const delta = a != null && b != null ? Math.round((a-b)*10)/10 : null;
  const diff = delta === null ? "差を算出できません" : delta === 0 ? "両地点は同じ通過数" :
    nameOf(sites[delta > 0 ? 0 : 1]) + "が " + fmt(Math.abs(delta)) + unit + "多い";
  const summary = !sites.length ? "集計できる地点なし" : ranked ? nameOf(sites[0])+" が最多" : sites.length === 2 ? diff
        : a == null ? "この時間は欠測" : nameOf(sites[0])+"　"+fmt(a)+unit;
  const prev = shiftDate(p.date, -1), next = shiftDate(p.date, 1);
  const canDay = (d:string) => (p.forecast ? data.calendar.predicted : data.calendar.observed).has(d);
  const daily = selectedDays(p).length > 1;
  const prior = p.forecast ? shiftDate(p.date,-7) : prev;
  const canCompare = data.calendar.observed.has(prior);
  const priorLabel = p.forecast ? "前週" : "前日";
  const hours = hoursOf(p);
  const weekly = !ranked && weeklyPair(p);
  const sourceLabel = weekly && p.assistForecastDate ? "実測と予測" : p.forecast ? "予測" : "実測";
  const chooseHour = (h:number) => apply(withTime(p,String(h)));
  const editSite = (i:number) => editPlaces(sites.map((v,j) => i === j ? undefined : v));
  const siteActions = sites.length === 2
    ? <button onClick={() => apply({...p,places:[sites[0]],view:"chart"})}>{weekly ? "2地点目を外す" : "比較を解除"}</button>
    : <button onClick={() => editPlaces([sites[0],undefined])}>＋ 比較地点を追加</button>;
  const ageAvailable = !p.assistForecastDate && !p.forecast && data.days.get(p.date)?.hasAttributes;
  // Use the same readings as the rendered card. Never scrape user input or the page.
  useLayoutEffect(() => {
    if (!onResult) return;
    const lines = [timeLabel(p)+" · "+ageLabel(p), summary,
      ...sites.map((site,i) => nameOf(site)+" "+fmt(values[i])+(values[i] == null ? "" : unit))];
    if (daily) {
      const dates = selectedDays(p);
      const rows = dailyValues(data,p,dates);
      rows.values.forEach((row,i) => lines.push(dates[i]+(p.assistForecastDate ? dates[i]===p.assistForecastDate ? " 予測" : " 実測" : "")+" "+row.map(n=>fmt(n)+(n==null?"":unit)).join(" / ")));
      if (rows.changes.length) {
        const signed = (n:number) => n.toLocaleString("ja-JP",{signDisplay:"exceptZero",maximumFractionDigits:1});
        lines.push("増減 "+rows.changes.map(({difference,percent}) => difference == null ? "比較不可" :
          signed(difference)+unit+(percent == null ? "" : " ("+signed(percent)+"%)")).join(" / "));
        if (rows.gapChange != null) lines.push("2地点の差の増減 "+signed(rows.gapChange)+unit);
      }
    }
    onResult(p.revision,lines.join("\n"));
  },[p.revision]);
  return <>
    <div className="as-summary-controls">
      <div className="lp-row as-sub"><b>{ranked ? "通過数ランキング" : weekly ? "前週との比較" : sites.length === 2 ? "2地点の比較" : "時間別の人通り"}</b>
        <small>{data.synthetic ? "合成データ · " : ""}{sourceLabel} · {ageLabel(p)}</small></div>
      <div className="as-dates"><button disabled={!canDay(prev)} onClick={() => day(prev, !!p.forecast)}>‹ 前日</button>
        <button aria-controls="map-date-picker" aria-label="結果の日付" className="as-filter" aria-expanded={picker==="date"} onClick={()=>toggle("date")}>{dateTitle(p)}</button>
        <button disabled={!canDay(next)} onClick={() => day(next, !!p.forecast)}>翌日 ›</button></div>
      <div className="as-controls">
        <button className="as-filter as-time" aria-label="結果の時間帯" aria-expanded={picker==="time"} onClick={()=>toggle("time")}>
          {timeTitle(p)}
        </button>
        <button className="as-filter" aria-expanded={picker==="age"} onClick={()=>toggle("age")}>年代</button>
        <select aria-label="結果の属性" disabled={!ageAvailable} value={p.age ?? ""}
          onChange={e => apply({...p,age:toAge(e.target.value)})}>{ageOptions}</select>
      </div>
    </div>
    {weekly ? <>
      <WeekCharts p={p} data={data} time={timeLabel(p)} choose={chooseHour} edit={editSite}
        change={next=>{if (picker) toggle(picker); apply(next);}}/>
      <div className="as-options as-week-actions">
        <button onClick={()=>{if (picker) toggle(picker); apply({...p,assistDates:undefined,assistForecastDate:undefined});}}>この日だけ表示</button>
        {siteActions}
      </div>
    </> : <>
    <div className="as-result" role="status">
      {!ranked && <button className="as-compare-day" disabled={!daily && !canCompare}
        onClick={()=>{
          if (picker) toggle(picker);
          apply({...p,metric:p.metric==="peak" ? "hour" : p.metric,assistEvent:undefined,assistForecastDate:!daily && p.forecast ? p.date : undefined,assistDates:daily ? undefined : [prior,p.date]});
        }}>{daily ? "この日だけ表示" : priorLabel+(canCompare ? "と比較" : "データなし")}</button>}
      <small>{p.metric === "peak" ? "最多の時間帯 · " : ""}{timeLabel(p)}の延べ通過数</small>
      <strong>{summary}</strong>
      {sites.map((s,i) => <div className="as-meter" key={s.locationId}>
        <div className="lp-row">{ranked ? <button onClick={() => apply({...p,view:"chart",places:[s],area:null})}>{i+1}　{nameOf(s)}</button>
          : <button title={s.displayName} onClick={() => editSite(i)}>{badge(i)}{nameOf(s)} ▾</button>}
          <b>{fmt(values[i])}{values[i] != null && unit}</b></div>
        <div><i style={{width:((values[i] ?? 0)/max*100)+"%",background:i===1?"var(--as-b)":"var(--ac)"}}/></div>
      </div>)}
    </div>
    {!ranked && <div className="as-history">
      <div className="lp-row as-sub"><b>時間別の推移</b><small>グラフを選んで時刻を変更</small></div>
      <HourPlot lines={sites.length === 2} p={p} hours={hours} labels={sites.map(nameOf)} choose={chooseHour}
        hourly={hours.map(h=>sites.slice(0,2).map(site=>read(p,site,h)))}/>
      <div className="as-options">{siteActions}</div>
    </div>}
    </>}
  </>;
}
