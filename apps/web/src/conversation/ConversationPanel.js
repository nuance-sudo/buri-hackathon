import { selectedDays, validateDays } from "./assist-calendar.js";
import { areaCamera } from "../pulse/geometry.js";
import { HeaderDate } from "./HeaderDate.js";
import { AssistPanel } from "./AssistPanel.js";
import { traceLayout } from "./assist-layout-trace.js";
import { requestLayout } from "./assist-request.js";
import { B3Choices } from "./B3Choices.js";
import { applyB3, b3Input, requestB3 } from "./b3-trial.js";
import { useTestRecorder } from "./test-recorder.js";
import { TestLogControls } from "./TestLogControls.js";
import { agentRuns } from "../../../../src/conversation/analysis.js";
import { periodAnswer } from "./period-answer.js";
import * as React from "react";
import { usePreviewAuth, VERSION_CHANGED } from "../api/client.js";
import { shiftDate } from "../../../../src/conversation/calendar.js";
import { labels } from "./snapshot.js";
import { firstObservationHour } from "../../../../src/conversation/time.js";
import { ProportionCard, ClarificationCard, CompareControls, SeriesTable } from "./AnswerCards.js";
import { FishingWait, FishingResult, landFish } from "./Fishing.js";
import { presentationFor } from "./presentation.js";
import { acceptsReply, initialSelection, selectDay, selectHour, selectSite } from "./selection-state.js";
import { asksEvent, createConversation } from "./conversation.js";
import { applyAutomatic } from "./automatic.js";
import { assertPlan, resolveTurn, selectiveDecisionsEnabled, allowedTeamOrigin } from "./decision.js";

const PREVIEW_DEBOUNCE_MS = 220;

export function ConversationPanel({
  data,
  open,
  committed,
  move: dispatch,
  bridge,
  camera,
  onOpen,
  onClose,
}) {
  const auth = usePreviewAuth();
  const testLog = useTestRecorder(auth, open);
  const legacy = import.meta.env.VITE_LEGACY_ROUTING === "true";
  const dailyLimit = import.meta.env.VITE_PUBLIC_SITE === "true" && auth && !auth.eventOpen;
  const h = React.createElement,
    { useRef, useState } = React;
  const { sites, festival: demoEvent, calendar: index, days } = data;
  const { places: pair, date } = committed;
  const publicSite = import.meta.env.VITE_PUBLIC_SITE === "true";
  const [assisted,setAssisted] = useState(() => publicSite || new URLSearchParams(location.search).get("assist") === "1");
  const [calendarSeed,setCalendarSeed] = useState();
  const assistActions = useRef(null);
  const pendingResult = useRef(null);
  const selectionRef = useRef(committed);
  const requestId = useRef(0);
  const [draft, write] = useState(""),
    [log, logSet] = useState([]),
    [history, showHistory] = useState(false);
  const b3Enabled = dailyLimit && !auth.guest && selectiveDecisionsEnabled() && import.meta.env.VITE_B3_TRIAL !== "false";
  const [request, setRequest] = useState(null);
  const [busy, setBusy] = useState(null);
  const [provider, setProvider] = useState("");
  const [error, setError] = useState(null);
  const pending = !!request;
  const last = log.at(-1);
  // Playback updates the map without creating a chat message. Do not revive
  // the previous answer's pending choice, ratio or two-hour comparison.
  const context = last && last.result !== committed
    ? [...log, { manual: true, result: committed }]
    : log;
  // A draft drives only the panel. Markers, camera and playback follow committed state.
  // An analysis preview has no actionable card or loaded comparison rows.
  // Operating the map during this preview must not commit the unfinished query.
  const selectable = request?.mode === "component" && !request.issue;
  const state = selectable ? request.task : committed;
  const first = firstObservationHour(state.date);
  const hours = Array.from({ length: 24 - first }, (_, i) => first + i);
  const field = useRef(null),
    body = useRef(null),
    composing = useRef(false),
    debounceTimer = useRef(null),
    activeCtrl = useRef(null);
  const tabs = {
    find: "地点",
    compare: "比較",
    when: "日時",
    filter: "属性",
    chart: "推移",
    rank: "順位",
    weather: "天気",
    event: "前週比",
    usual: "普段と比較",
    tram: "電停",
  };
  const titles = {
    home: "2地点の通過数",
    find: "地点を選択",
    compare: "2地点を比較",
    when: "日付と時間帯",
    filter: "属性で絞り込み",
    chart: "時間別の通過数",
    rank: "通過数ランキング",
    weather: "天気と通過数",
    event: "前週との比較",
    usual: "普段との比較",
    tram: "最寄りの電停",
    map: "地図の表示範囲",
    help: "どれを調べますか？",
  };
  const {
    delta,
    signed,
    name,
    fmt,
    day,
    byId,
    rangeMode,
    metricName,
    span,
    timeLabel,
    units,
    read,
    pool,
    order,
    planMap,
    compareDays,
    peak,
    normalize,
    candidates,
    pairFor,
    condition,
    siteNames,
    prepare,
    route,
    resolveChoiceRequest,
    fallback,
    concise,
    areaAnswer,
    usualAnswer,
    tramData,
  } = createConversation(data, pair, context);
  function metricPicker() {
    return h(
      "div",
      { className: "calc-picker" },
      pills(
        Object.entries(metricName).filter(([key]) => (!hasAreas(state) && view !== "usual") || key !== "peak"),
        (metric) => {
          const patch = { metric };
          if (metric === "peak") patch.hour = peak(state) ?? state.hour;
          if (metric === "sum" || metric === "mean") patch.hour = Math.min(state.to, Math.max(state.from, t));
          change(patch);
        },
        state.metric,
      ),
      rangeMode(state) &&
        hint(
          span(state) +
            "の" +
            (state.to - state.from + 1) +
            "時間" +
            (state.metric === "sum" ? "合計" : "平均") +
            (hasAreas(state) || view === "usual" ? "" : " ・ グラフを押すと時刻別に戻ります。"),
        ),
      state.metric === "peak" &&
        hint(span(state) + "の有効な時間から" + (places.length > 1 ? "2地点合計" : "通過数") + "が最大の時刻を表示。"),
    );
  }
  const move = (pl, frame, cam) => {
    assertPlan(pl, sites);
    dispatch(pl, frame, cam, planMap(pl));
  };
  const view = state.view,
    places = state.places,
    ranked = order(state);
  const previewFrame = (pl) =>
    pl.areaIds ? sites.filter(p => pl.areaIds.includes(p.areaId)) : pl.all
      ? sites
      : pl.view === "rank"
        ? order(pl).slice(0, 5)
        : pl.view === "event" && pl.date === data.festival?.session.dateJst && pl.places.some((p) => p.locationId === "17")
          ? [...pl.places, data.festival.venue]
          : pl.places;
  const frameKey = (pl) =>
    previewFrame(pl)
      .map((p) => p.locationId)
      .join(",") +
    "#" +
    (pl.zoom || 0);
  const hasAreas = (pl) => Boolean(pl?.areaIds?.length);
  const formatError = (err) => err?.name === "AgentDailyLimit"
    ? `本日の詳しい分析は${agentRuns.dailyPerUser}回までです。日本時間の午前0時に再開します。通常の質問や地図操作は引き続き使えます。`
    : err?.name === "AgentEventLimit"
    ? `本日の詳しい分析は全体で${agentRuns.eventTotal}回に達しました。通常の質問や地図操作は引き続き使えます。`
    : err?.name === "DailyLimit"
    ? legacy ? "本日の質問は30回に達しました。日本時間の午前0時からまた質問できます。"
      : "本日のAI利用枠に達しました。通常の質問や地図操作は引き続き使えます。"
    : err?.message === VERSION_CHANGED ? VERSION_CHANGED : err?.name === "TrialEnded"
    ? "AIの利用期間または回数の上限に達しました。「条件」から地図を操作できます。"
    : err?.name === "TimeoutError"
    ? "応答に時間がかかっています。地図を保ったまま、もう一度お試しください。"
    : "回答を確認できませんでした。地図と会話はそのままです。";
  function abortPending() {
    requestId.current++;
    clearTimeout(debounceTimer.current);
    debounceTimer.current = null;
    activeCtrl.current?.cancelTrace?.();
    activeCtrl.current?.controller.abort();
    activeCtrl.current = null;
    setBusy(null);
  }
  function activeItem(item) {
    return item && item === last && item.result === committed && item.result.version === data.version &&
      !pending && !draft && !busy;
  }
  // One gate for chat, confirmation and data-bearing manual actions. A stale
  // response cannot be accepted even when an adapter ignores cancellation.
  async function runLatest(phase, work, apply, key, trace) {
    if (key && activeCtrl.current?.key === key) return;
    abortPending();
    const controller = new AbortController();
    const job = {
      controller, key, signal: controller.signal, id: requestId.current,
      version: committed.version, revision: committed.revision,
    };
    if (phase === "submit") job.cancelTrace = () => testLog.record(committed, committed, {
      kind: "cancel", operation: key?.split(":")[0], ...trace?.(),
    });
    activeCtrl.current = job;
    setBusy({ phase });
    setError(null);
    const current = () => acceptsReply(selectionRef.current, requestId.current, job);
    try {
      const result = await work(job.signal);
      if (current()) {
        job.cancelTrace = null;
        apply(result);
      }
    } catch (err) {
      if (current()) {
        if (phase === "submit") testLog.record(committed, committed, {
          kind: "error", ...trace?.(), issue: ["AgentDailyLimit", "AgentEventLimit", "DailyLimit",
            "TrialEnded", "TimeoutError"].includes(err?.name) ? err.name : err?.message === VERSION_CHANGED ? "version" : "failure",
        });
        // Stop sibling reads when a comparison can no longer complete.
        controller.abort();
        if (!open) onOpen();
        setError(formatError(err));
      }
    } finally {
      if (activeCtrl.current === job) {
        activeCtrl.current = null;
        setBusy(null);
      }
    }
  }
  async function loadForAnswer(req, phase, signal) {
    const { task, comparison, tool } = req;
    if (comparison) {
      if (phase !== "submit") return;
      await data.ensureMeasurements(comparison.dates, signal);
      if (comparison.kind === "dates" && comparison.explain) {
        await Promise.all(comparison.dates.map(async date => {
          try { await data.loadWeather(date, signal); }
          catch (error) {
            signal.throwIfAborted();
            if (error?.message === VERSION_CHANGED) throw error;
            // Weather is optional. A missing observation must not hide the counts.
          }
        }));
      }
      return;
    }
    if (hasAreas(task)) return;
    if (task.view === "usual") {
      if (phase === "submit") await data.ensureUsual(task.date, signal);
      return;
    }
    // Only component previews render detail rows. Explanations use the previous
    // week's counts (and sometimes temperature) after the tool is selected.
    if (phase === "preview" && req.mode !== "component") return;
    const explain = tool?.operation === "compare" || tool?.operation === "series";
    const prior = task.view === "event" || tool?.operation === "rate" ||
      (explain && !["map", "tram", "rank"].includes(task.view));
    const temperature = explain && (task.view === "weather" || (task.view === "event" && !rangeMode(task)));
    const transit = task.view === "tram" || (req.multi && task.view === "event" && /電停/.test(req.q));
    await Promise.all([
      prior && data.ensurePrior(task.date, temperature, signal),
      transit && data.ensureAccess(signal),
    ]);
  }
  async function resolve(text, phase) {
    const format = last?.result === committed && presentationFor(text, last);
    if (format) {
      if (phase === "submit") changeFormat(last, format, text);
      return;
    }
    const input = b3Enabled && phase === "submit" &&
      b3Input(text, context, committed, candidates(text).length > 0);
    if (input) return resolveB3(input);
    const started = performance.now(), routes = [];
    const trace = () => ({ question: text, routes, elapsedMs: Math.round(performance.now() - started) });
    let fishingSince;
    await runLatest(phase, async signal => {
      const req = await route(text, committed, signal);
      signal.throwIfAborted();
      if (phase === "submit" && req.mode === "agent" && !req.issue) {
        fishingSince = performance.now();
        setBusy({ phase, fishingSince });
      }
      let resolved = await resolveTurn({ auth, text, reroute: route, trace: stage => routes.push(stage),
        localRules: import.meta.env.VITE_STRANDS_ANALYSIS !== "fixed" &&
          import.meta.env.VITE_EXTRACTION_TRIAL !== "true" && import.meta.env.VITE_CONVERSATION_CONDITIONS !== "true",
        analysisData: import.meta.env.VITE_STRANDS_ANALYSIS === "fixed" ? data : undefined, base: committed, log: context, req, phase, signal });
      signal.throwIfAborted();
      if (resolved.action) {
        const next = await applyAutomatic(req, resolved.action, committed, signal, { route, resolveChoiceRequest });
        signal.throwIfAborted();
        resolved = { ...next, provider: resolved.provider };
      }
      if (!resolved.issue) {
        assertPlan(resolved.task, sites);
        await loadForAnswer(resolved, phase, signal);
      }
      return resolved;
    }, resolved => {
      setProvider(resolved.provider);
      if (phase === "preview") setRequest(resolved);
      else commit(text, resolved, { fishingSince, trace: trace() });
    }, undefined, trace);
  }
  function viaText(text, isComposing = false) {
    abortPending();
    write(text);
    showHistory(false);
    setError(null);
    setRequest(null);
    if (dailyLimit || !text.trim() || composing.current || isComposing) return;
    debounceTimer.current = setTimeout(() => resolve(text, "preview"), auth ? 700 : PREVIEW_DEBOUNCE_MS);
  }
  function addForecastSource(req, answer) {
    const pl = req.task;
    if (pl.forecast && !req.issue && !req.comparison) {
      const model = data.predictions.get(pl.date)?.models[0];
      answer.refs = [pl.date + " の人流予測（実測ではありません）" +
        (model ? " ・ " + model.label + " ・ 発行 " + model.issuedAt : ""), ...(answer.refs ?? [])];
    }
  }
  function commit(text, req, { manual = false, replace = false, fishingSince, trace, kind } = {}) {
    if (!text.trim()) return;
    const pl = req.task;
    // Only call the local analysis adapter on a submitted fallback, never on a keystroke.
    const answer = req.comparison
      ? periodAnswer(data, pl, req.comparison, req.context, name)
      : !req.issue && (hasAreas(pl) || pl.view === "usual")
        ? (hasAreas(pl) ? areaAnswer(pl) : usualAnswer(pl))
        : req.mode === "agent"
          ? fallback(req, committed)
          : { body: concise(pl) };
    addForecastSource(req, answer);
    const issue = req.issue || answer.issue;
    const dest = answer.mapState || pl;
    const result = issue ? committed : {
      ...dest, zoom: 0, version: data.version, revision: committed.revision + 1,
    };
    if (!issue) {
      if (!dest.zoom && frameKey(dest) === frameKey(committed) && dest.view !== "map") move(result);
      else mapTo(result, dest.zoom);
    }
    const resume =
      req.issue === "notice" || (req.issue === "limit" && ["path", "future"].includes(pl.blocked))
        ? { ...pl, blocked: null }
        : null;
    const item = {
      query: text.trim(),
      request: req,
      result,
      answer,
      catchResult: !issue && req.mode === "agent" && fishingSince != null
        ? landFish(fishingSince, performance.now()) : undefined,
      comparison: req.comparison,
      mode: req.mode,
      issue,
      manual,
      resume,
      resumeForecast: req.resumeForecast,
      clarify: req.clarify,
    };
    testLog.record(committed, result, {
      kind: kind ?? (trace ? "submit" : "manual"), ...trace, provider: req.provider,
      mode: req.mode, operation: req.operation ?? req.tool?.operation, issue: issue || undefined,
      comparisonDates: req.comparison?.dates, answer: answer.body,
    });
    logSet(old => (replace || (manual && old.at(-1)?.manual) ? [...old.slice(0, -1), item] : [...old, item]));
    finish();
  }
  function resolveB3(input) {
    const started = performance.now(), routes = ["b3"];
    const trace = () => ({ question: input.text, routes, elapsedMs: Math.round(performance.now() - started) });
    return runLatest("submit", async signal => {
      const selection = await requestB3(auth, input, signal);
      routes.push(selection.id);
      const req = selection.id === "none" ? undefined :
        await applyB3(selection.id, context, committed, data, signal);
      return { selection, req };
    }, ({ selection, req }) => {
      if (!req) {
        const unclear = selection.id === "none";
        testLog.record(committed, committed, {
          kind: "submit", ...trace(), provider: "B-3 · Decisions", operation: selection.id,
          issue: unclear ? "clarify" : "unavailable",
        });
        setProvider("B-3 · Decisions");
        setError(unclear ? "操作を特定できませんでした。比べたい地点や日時を指定してください。"
          : "この条件の実測がそろわないため、地図を変更しませんでした。");
        return;
      }
      assertPlan(req.task, sites);
      setProvider(req.provider);
      commit(input.text, { ...req, b3: selection, q: normalize(input.text), context: condition(req.task) },
        { trace: trace() });
    }, "b3", trace);
  }
  function submit(text = draft) {
    if (activeCtrl.current?.key === "b3") return;
    if (!text.trim()) return;
    abortPending();
    showHistory(false);
    setError(null);
    setRequest(null);
    if (text !== draft) write(text);
    void resolve(text, "submit");
    if (window.matchMedia("(max-width:790px)").matches) field.current?.blur();
    else field.current?.focus({ preventScroll: true });
  }
  function update(pl, { preview = false, replace = false, notice = "" } = {}) {
    abortPending();
    if (pl === committed) {
      finish();
      return;
    }
    const task = prepare({ ...pl, blocked: null });
    const title = hasAreas(task) ? "エリア合計" : titles[task.view];
    const keepQuestion = replace && last && !last.manual;
    const query = keepQuestion ? last.query : preview && draft ? draft : title + "　" + condition(task);
    const req = { task, mode: "component", q: normalize(query) };
    if (task.slots && task.baseline === "pair") {
      Object.assign(req, { mode: "agent", operation: "hours", slots: task.slots, rate: !!last?.request?.rate,
        tool: { name: "timeSeries", operation: "hours" }, context: condition(task) });
      if (hasAreas(task)) req.comparison = { kind: "hours", dates: [task.date], slots: task.slots };
    }
    try {
      commit(query, req, { manual: !preview && !keepQuestion, replace });
      if (notice) setProvider(notice);
    } catch (err) {
      setError(formatError(err));
    }
  }
  // Only explicit controls inside a preview can accept it. Map and playback
  // events always start from the committed state, even with a draft on screen.
  function change(patch) {
    const next = { ...state, ...patch, view: patch.view ?? (state.view === "home" ? "chart" : state.view) };
    if (patch.metric && next.baseline === "pair") {
      next.slots = undefined;
      next.baseline = undefined;
    }
    const metricOnly = patch.metric && Object.keys(patch).length === 1;
    update(next, { preview: selectable, replace: !selectable && !history && metricOnly && activeItem(last) && !last.issue });
  }
  function openPlan(text, pl) {
    abortPending();
    try {
      const baseline = pl.view === "event" ? "week" : undefined;
      commit(text, { task: prepare({ ...pl, baseline, slots: undefined }), mode: "component", q: normalize(text) }, { manual: true });
    } catch (err) {
      setError(formatError(err));
    }
  }
  function mapTo(pl, deltaZoom) {
    const cam = deltaZoom ? camera() : null;
    const zoom = cam ? { center: cam.center, zoom: cam.zoom + deltaZoom } : null;
    move(pl, previewFrame(pl), zoom);
  }
  React.useEffect(() => {
    if (!open) return;
    const map = document.querySelector(".observation-map");
    const nodes = [],
      view = committed.view;
    const labelPlaces = view === "rank" ? order(committed).slice(0, 5) : committed.places;
    const mark = () => {
      if (!committed.all)
        labelPlaces.forEach((p, i) => {
          const pin = map?.querySelector('[data-location="' + p.locationId + '"]');
          if (pin instanceof HTMLElement) {
            pin.dataset.lp = view === "rank" ? String(i + 1) : i ? "B" : "A";
            nodes.push(pin);
          }
        });
    };
    mark();
    const retry = nodes.length === 0 ? setTimeout(mark, 350) : null;
    return () => {
      clearTimeout(retry);
      nodes.forEach((pin) => delete pin.dataset.lp);
    };
  }, [open, committed]);
  React.useEffect(() => () => {
    clearTimeout(debounceTimer.current);
    activeCtrl.current?.controller.abort();
  }, []);
  React.useLayoutEffect(() => {
    const changed = selectionRef.current !== committed;
    selectionRef.current = committed;
    if (!open || (changed && activeCtrl.current)) {
      abortPending();
      finish();
    }
  }, [open, committed]);
  function finish() {
    setRequest(null);
    setError(null);
    write("");
    showHistory(false);
    body.current?.scrollTo(0, 0);
  }
  function cancel() {
    abortPending();
    finish();
  }
  function cancelPending() {
    abortPending();
    setRequest(null);
    setError(null);
  }
  function clear() {
    abortPending();
    composing.current = false;
    try {
      const reset = initialSelection(sites, data.initialPeriod, data.version, committed.revision + 1);
      const station = areaCamera(sites, "1");
      move(reset, station ? undefined : sites, station && { ...station, bearing: 0 });
      testLog.record(committed, reset, { kind: "clear" });
    } catch (err) {
      setError(formatError(err));
      return;
    }
    logSet([]);
    setProvider("");
    finish();
  }
  function escape() {
    if (history) {
      showHistory(false);
      return true;
    }
    if (pending || activeCtrl.current || debounceTimer.current || draft) {
      cancel();
      return true;
    }
    if (last?.issue && last.clarify && activeItem(last)) {
      cancelChoice();
      return true;
    }
    return false;
  }
  function seek(t) {
    update(selectHour(state, t), { preview: selectable });
  }
  function pick(p) {
    if (p) update(selectSite(state, p), { preview: selectable });
  }
  function choosePoint(place, hour) {
    const site = typeof place === "string" ? byId(place) : place;
    if (site != null && !sites.includes(site)) return;
    if (place != null && !site) return;
    const selected = site ? selectSite(committed, site) : committed;
    const next = selectHour(selected, hour);
    if (next === committed && !committed.baseline) return;
    update({ ...next, baseline: undefined, slots: undefined, view: next.areaIds ? "compare" : "chart" });
  }
  async function chooseDay(date, forecast = !index.observed.has(date)) {
    if (assisted && committed.view !== "home" && !committed.areaIds && !committed.slots && !committed.all) {
      const next = selectDay(committed, date, forecast, true);
      if (forecast && committed.age !== null) {
        cancelPending();
        if (!open) onOpen();
        setError("予測は全体のみです。属性を全体に戻してから選んでください。");
        return;
      }
      return applyAssist({ ...next, assistDates:undefined, assistForecastDate:undefined, assistEvent:undefined, view: committed.view });
    }
    if (!(forecast ? index.predicted : index.observed).has(date)) {
      abortPending();
      setRequest(null);
      if (!open) onOpen();
      setError("この日のデータはありません。別の日を選んでください。");
      return;
    }
    if (date === committed.date && forecast === !!committed.forecast) return cancel();
    setRequest(null);
    await runLatest("submit", async signal => {
      await data.ensure(date, signal);
      signal.throwIfAborted();
      const next = selectDay(committed, date, forecast, days.get(date).hasAttributes);
      await loadForAnswer({ task: next }, "submit", signal);
      return next;
    }, next => update(next, {
      notice: next.age == null && committed.age != null ? "このデータでは属性を選べないため全体に戻しました。" : "",
    }), "day:" + date + ":" + forecast);
  }
  function changeFormat(item, format, text) {
    if (item !== last || !item || item.result !== committed || !["table", "chart"].includes(format)) return;
    abortPending();
    testLog.record(committed, committed, { kind: "format", question: text, operation: format });
    logSet(old => [...old.slice(0, -1), { ...item, format }]);
    finish();
  }
  function adjustRatio(item, ratio) {
    if (!activeItem(item) || !item.answer.proportion || !Number.isFinite(ratio) || ratio < 0 || ratio > 100) return;
    const req = { ...item.request, ratio, parameters: { ...item.answer.proportion.parameters, factor: ratio / 100 } };
    // A coefficient belongs only to this answer. Do not move the map or
    // change the condition revision for an already loaded calculation.
    const answer = fallback(req, committed);
    addForecastSource(req, answer);
    testLog.record(committed, committed, { kind: "ratio", operation: String(ratio), answer: answer.body });
    logSet(old => [...old.slice(0, -1), { ...item, request: req, answer }]);
  }
  async function resolveChoice(item, choice) {
    if (!activeItem(item) || !item.issue) return;
    await runLatest("submit", async signal => {
      const resolved = await resolveChoiceRequest(item.request, choice, committed, signal);
      signal.throwIfAborted();
      if (!resolved.issue) {
        assertPlan(resolved.task, sites);
        await loadForAnswer(resolved, "submit", signal);
      }
      return resolved;
    }, resolved => commit(item.query, resolved, { replace: true, kind: "choice" }));
  }
  function cancelChoice() {
    if (!last?.issue || last.result !== committed) return;
    abortPending();
    testLog.record(committed, committed, { kind: "cancel", operation: "choice" });
    logSet(old => old.slice(0, old.findLastIndex(item => !item.issue) + 1));
    finish();
    field.current?.focus({ preventScroll: true });
  }
  async function chooseBasis(view) {
    if (!["event", "usual"].includes(view) || committed.forecast || hasAreas(committed) ||
        committed.view === view || committed.metric === "peak" || last?.result !== committed || last?.issue) return;
    const task = { ...committed, view, baseline: view === "usual" ? "usual" : "week", slots: undefined };
    await runLatest("submit", signal => loadForAnswer({ task }, "submit", signal),
      () => update(task, { replace: true }), "baseline:" + view);
  }
  bridge.current = {
    cancelPending,
    pick: (id, opensPanel) => {
      const site = byId(id);
      if (site && assisted && open && assistActions.current?.pick(site)) return;
      if (site && opensPanel && !open) testLog.start();
      if (site) update(selectSite(committed, site));
    },
    seek: hour => update(selectHour(committed, hour)),
    day: chooseDay,
    escape: () => assisted ? !!assistActions.current?.escape() : escape(),
  };
  async function tab(v) {
    if (v === "usual" && state.forecast) return;
    const next = { ...committed, view: v, zoom: 0, all: false, areaIds: undefined, blocked: null,
      baseline: v === "usual" ? "usual" : v === "event" ? "week" : undefined, slots: undefined };
    if (v === "compare") next.places = pairFor(committed.places);
    if (v === "tram" || (v === "usual" && next.metric === "peak")) next.metric = "hour";
    if (!["usual", "event", "tram"].includes(v)) {
      update(next);
      return;
    }
    setRequest(null);
    await runLatest("submit", signal => loadForAnswer({ task: next }, "submit", signal),
      () => update(next), "tab:" + v);
  }
  const btn = (text, fn, cls = "", on, props = {}) =>
    h("button", { type: "button", className: cls, onClick: fn, "aria-pressed": on, ...props }, text);
  const row = (...elements) => h("div", { className: "lp-row" }, ...elements);
  const label = (text) => h("div", { className: "lp-label" }, text);
  const hint = (text) => h("div", { className: "lp-hint" }, text);
  const badge = (i) => h("i", { className: "lp-badge b" + i }, view === "rank" ? String(i + 1) : i ? "B" : "A");
  const pills = (items, fn, selected) =>
    h(
      "div",
      { className: "lp-options" },
      items.map(([v, title]) => btn(title, () => fn(v), "", selected === v, { key: String(v) })),
    );
  const dateButtons = () => h("div", { className: "lp-options" },
    btn("最新の実測", () => chooseDay(index.latest, false), "", !state.forecast && state.date === index.latest),
    index.observed.has(shiftDate(state.date, -7)) &&
      btn("前週 " + day(shiftDate(state.date, -7)), () => chooseDay(shiftDate(state.date, -7), false)),
    index.observed.has("2026-06-13") && btn("6/13の収録例", () => chooseDay("2026-06-13", false)),
    index.predicted.size > 0 && h("select", { "aria-label": "発行済みの予測", value: state.forecast ? state.date : "",
      onChange: e => e.target.value && chooseDay(e.target.value, true) },
      h("option", { value: "", disabled: true }, "予測日を選ぶ"),
      [...index.predicted].map(d => h("option", { key: d, value: d }, d + " 予測"))));
  const attrs = () => !state.forecast && days.get(state.date).hasAttributes
    ? pills([[null, "全体"], ...labels.map((v, i) => [i, v])], (age) => change({ age }), state.age)
    : hint("この収録版では全体の通過数を確認できます。");
  const selector = (p, i) =>
    h(
      "div",
      { className: "lp-select", key: i },
      badge(i),
      h(
        "select",
        {
          "aria-label": i ? "比較地点B" : "観測地点A",
          value: p.locationId,
          onChange: (/** @type {React.ChangeEvent<HTMLSelectElement>} */ e) => {
            const next = places.slice();
            next[i] = byId(e.target.value);
            change({ places: next, all: false, areaIds: undefined });
          },
        },
        sites.map((s) =>
          h("option", { key: s.locationId, value: s.locationId, disabled: s === places[1 - i] }, s.displayName),
        ),
      ),
      places.length === 2 &&
        btn("×", () => pick(places[1 - i]), "lp-x", undefined, { "aria-label": name(p) + "を外す" }),
    );
  function finder() {
    const options = candidates(draft || last?.query || "");
    return h(
      "div",
      null,
      label(options.length ? "候補を選んで地図を拡大" : "観測地点を選択"),
      h(
        "div",
        { className: "lp-stack" },
        (options.length ? options : sites)
          .slice(0, pending ? 3 : 6)
          .map((p) =>
            btn(
              h(
                React.Fragment,
                null,
                h("span", null, p.displayName),
                h("strong", null, fmt(read(state, p)) + " " + units(state)),
              ),
              () => pick(p),
              "lp-place",
              places.includes(p),
              { key: p.locationId },
            ),
          ),
      ),
      label("すべての地点から選ぶ"),
      selector(places[0], 0),
    );
  }
  const t = state.hour,
    values = places.map((p) => read(state, p)),
    missing = values.includes(null);
  function summary() {
    const max = Math.max(1, ...values.filter((n) => n !== null));
    return h(
      "div",
      { className: "lp-values", "aria-live": "polite", "aria-atomic": true },
      places.map((p, i) =>
        h(
          "div",
          { className: "lp-value b" + i, key: p.locationId, title: p.displayName },
          badge(i),
          h("span", null, name(p)),
          h("strong", null, fmt(values[i]), h("small", null, " " + units(state))),
          h("div", { className: "lp-gauge" }, h("i", { style: { width: (100 * values[i]) / max + "%" } })),
        ),
      ),
      missing
        ? h(
            "div",
            { className: "lp-note" },
            "この条件に有効な値がありません。",
            btn("全体で見る", () => change({ age: null })),
          )
        : values.length === 2 &&
            h(
              "div",
              { className: "lp-delta" },
              values[0] === values[1]
                ? "2地点は同数"
                : name(places[+(values[1] > values[0])]) +
                    "が " +
                    fmt(Math.abs(delta(values[1], values[0]))) +
                    " " +
                    units(state) +
                    "多い",
            ),
    );
  }
  function times() {
    return h(
      "div",
      { className: "lp-time" },
      btn("−", () => seek(t - 1), "", undefined, { disabled: t <= first, "aria-label": "1時間前" }),
      h("input", {
        type: "range",
        min: first,
        max: 23,
        value: t,
        onChange: (e) => seek(+e.target.value),
        "aria-label": "プレビューの時刻",
      }),
      h("b", null, t + "時台"),
      btn("＋", () => seek(t + 1), "", undefined, { disabled: t === 23, "aria-label": "1時間後" }),
    );
  }
  // Both the chart and table project these same readings. Only changing a
  // selection can invalidate them. A preview must not replace a saved answer.
  const plotData = React.useMemo(() => {
    if (hasAreas(state) || !["chart", "compare", "when", "filter"].includes(view)) return null;
    return {
      series: state.places.map((p) => hours.map((i) => read(state, p, i))),
      maxTime: peak(state),
    };
  }, [data, state]);
  function plot(live) {
    if (!plotData) return null;
    const { series, maxTime } = plotData;
    const max = Math.max(1, ...series.flat().filter((v) => v != null));
    const step = 338 / hours.length;
    const x = (i) => (i - first + 0.5) * step,
      y = (v) => 77 - (v * 65) / max;
    const options = hours.filter((i) => i >= state.from && i <= state.to);
    const select = (i, hour) => {
      if (activeItem(last)) choosePoint(places[i], hour);
    };
    const describeHour = i => series.map((a, j) => {
      const value = a[i - first];
      return name(places[j]) + " " + (value == null ? "欠測" : fmt(value) + "件");
    }).join(" / ");
    const graph = (target) =>
      h(
        "div",
        { className: "lp-graph" },
        h(
          "svg",
          { viewBox: "0 0 338 100", "aria-hidden": true },
          [12, 44, 77].map((i) =>
            h("path", { d: "M0 " + i + "H338", stroke: "#dce3ef", strokeDasharray: "3 4", key: i }),
          ),
          options.length < hours.length &&
            h("rect", { x: x(state.from) - step / 2, width: step * options.length, y: 4, height: 74, fill: "#155df908" }),
          h("rect", { x: x(t) - step / 2, y: 3, width: step, height: 76, rx: 4, fill: "#155df91d" }),
          series.map((values, i) =>
            h(
              "g",
              { key: i, fill: i ? "#e9701b" : "#175ef4", opacity: target == null || target === i ? 1 : 0.35 },
              h("path", {
                fill: "none",
                stroke: i ? "#e9701b" : "#175ef4",
                strokeWidth: 2,
                strokeLinejoin: "round",
                d: values
                  .map((v, j) => (v === null ? "" : (values[j - 1] == null ? "M" : "L") + x(hours[j]) + " " + y(v)))
                  .join(" "),
              }),
              values[t - first] != null &&
                h("circle", { cx: x(t), cy: y(values[t - first]), r: 4, stroke: "#ffffff", strokeWidth: 1.5 }),
            ),
          ),
          (first ? [5, 9, 14, 19, 23] : [0, 6, 12, 18, 23]).map((i) =>
            h("text", { key: i, x: x(i), y: 94, fontSize: 10, textAnchor: "middle", fill: "#566582" }, i + "時"),
          ),
        ),
        h(
          "div",
          { className: "lp-hit" },
          hours.map((i) =>
            btn("", () => target == null ? seek(i) : select(target, i), "", undefined, {
              key: i,
              title: i + "時台  " + describeHour(i),
              "aria-label": i + "時台を表示",
              "aria-description": describeHour(i),
            }),
          ),
        ),
      );
    return h(
      "div",
      { className: "lp-plot" },
      row(
        h("b", null, state.from === first && state.to === 23 ? "時間別推移" : state.from + "〜" + state.to + "時台"),
        maxTime !== undefined &&
          btn((places.length === 2 ? "合計" : "") + "ピーク " + maxTime + "時 ↗", () => seek(maxTime), "lp-peaktime"),
      ),
      live ? graph(null) : h(SeriesTable, {
        key: places.map(p => p.locationId).join(","),
        labels: places.map(name), hours, series, graph,
        format: last.format,
        onPoint: select,
        onFormat: format => changeFormat(last, format),
      }),
      times(),
    );
  }
  function calendar() {
    const ranges = [
      [first, 23, "終日"],
      [6, 10, "朝"],
      [11, 15, "昼"],
      [16, 18, "夕方"],
      [19, 23, "夜"],
    ];
    const limit = (v, start) =>
      h(
        "select",
        {
          value: v,
          "aria-label": start ? "開始時刻" : "終了時刻",
          onChange: (/** @type {React.ChangeEvent<HTMLSelectElement>} */ e) => {
            const n = +e.target.value;
            change({
              metric: rangeMode(state) ? state.metric : "sum",
              ...(start
                ? { from: n, to: Math.max(n, state.to), hour: n }
                : { to: n, from: Math.min(n, state.from), hour: n }),
            });
          },
        },
        hours.map((i) => h("option", { value: i, key: i }, i + "時台")),
      );
    return h(
      "div",
      null,
      label("実測と予測 ・ 画面上部の日付でも選べます"),
      dateButtons(),
      label(`観測時間 ${first}時〜24時（終了時台を含む）`),
      pills(
        ranges.map(([a, b, z], i) => [i, z]),
        (i) => {
          const [from, to] = ranges[i];
          change({ from, to, hour: from, metric: "sum" });
        },
        ranges.findIndex(([a, b]) => a === state.from && b === state.to),
      ),
      row(
        limit(state.from, true),
        "〜",
        limit(state.to, false),
        btn("ピークへ", () => seek(peak(state)), "", undefined, { disabled: peak(state) == null }),
      ),
    );
  }
  function ranking() {
    return h(
      "div",
      null,
      pills(
        [
          [null, "全地点"],
          ["1", "富山駅周辺"],
          ["2", "総曲輪・西町"],
        ],
        (area) => change({ area }),
        state.area ?? null,
      ),
      times(),
      label(
        "上位" +
          Math.min(5, ranked.length) +
          "地点を地図に表示 ・ 有効 " +
          ranked.length +
          " / " +
          pool(state).length +
          " 地点",
      ),
      ranked.slice(0, 5).map((p, i) =>
        h(
          "div",
          { key: p.locationId, className: "lp-rank" },
          btn(
            h(
              React.Fragment,
              null,
              h("b", null, i + 1),
              h("span", { title: p.displayName }, name(p)),
              h("strong", null, fmt(read(state, p)) + " " + units(state)),
              h("i", { style: { width: (read(state, p) / Math.max(1, read(state, ranked[0]))) * 96 + "%" } }),
            ),
            () => pick(p),
            "lp-rankbtn",
          ),
        ),
      ),
      hint("地点を押すと、その場所の時間別推移を表示します。"),
    );
  }
  function weather() {
    const cells = [
      ["気温", "air_temperature_c", "℃"],
      ["降水量", "precipitation_mm", "mm"],
      ["日照時間", "sunshine_hours", "h"],
    ];
    return h(
      "div",
      null,
      dateButtons(),
      label(t + "時の気象"),
      h(
        "div",
        { className: "lp-metrics" },
        cells.map(([title, k, u]) => {
          const v = days.get(state.date).weather.find((m) => m.hourJst === t && m.metricKey === k)?.value;
          return h("div", { key: k }, title, h("b", null, v == null ? "—" : v + " " + u));
        }),
      ),
      hint("富山地方気象台 ・ スライダーで観測時刻を切り替えられます。"),
    );
  }
  function festival() {
    const nearby = places.some((p) => p.locationId === "17");
    const question = pending ? request?.q : last?.query;
    const showFestival = demoEvent?.session.dateJst === state.date &&
      (nearby || asksEvent(question ?? ""));
    const prior = shiftDate(state.date, -7);
    return h(
      "div",
      { className: "lp-fest" },
      h("strong", null, showFestival ? demoEvent.event.eventName :
        state.date + (state.forecast ? " の予測と前週の実測" : " と前週の実測")),
      showFestival && hint(demoEvent.venue.displayName + " ・ 6/13 10:30–16:00"),
      hint("選択地点の前週比較 ・ " + timeLabel(state)),
      places.map((p) => {
        const { before, now, diff, percent } = compareDays(state, p);
        const rate = percent == null ? (diff == null ? "算出不可（欠測）" : "算出不可（基準0件）")
          : signed(Math.round(percent * 10) / 10) + "%";
        const count = n => n == null ? "欠測" : fmt(n) + units(state);
        return h(
          "div",
          { key: p.locationId },
          label(name(p) + "　有効" + (before == null ? "0" : "1") + "/1日"),
          h("div", null, "当日 − 前週　" + (diff == null ? "算出不可" : signed(diff) + units(state)) + " ・ 増減率 " + rate),
          pills(
            [
              [prior, day(prior) + " 実測　" + count(before)],
              [state.date, day(state.date) + (state.forecast ? " 予測　" : " 実測　") + count(now)],
            ],
            (date) => chooseDay(date, date === state.date && state.forecast),
            state.date,
          ),
        );
      }),
      showFestival && hint("催し以外の影響も含みます。"),
      showFestival && !nearby && btn("会場最寄りの総曲輪フェリオへ", () => pickVenue()),
      showFestival && (rangeMode(state) ? state.from < 11 || state.to > 15 : t < 11 || t > 15) &&
        btn("開催中の11〜15時台を集計", () => change({ hour: 11, from: 11, to: 15, metric: "sum" })),
    );
  }
  function pickVenue() {
    openPlan("会場最寄りを前週と比較", { ...state, view: "event", places: [byId("17")], all: false, areaIds: undefined });
  }
  const focusAfterChange = useRef(null);
  function controls(item) {
    const pl = item.result;
    if (item.mode === "agent" && item.request?.operation !== "rate") return null;
    const compare = !pl.forecast && !hasAreas(pl) && pl.metric !== "peak" &&
      (pl.view === "usual" || pl.view === "event");
    const aggregate = rangeMode(pl) && (compare || ["compare", "filter", "chart", "when"].includes(pl.view));
    if (!compare && !aggregate) return null;
    return h(CompareControls, {
      basis: compare ? pl.view : undefined,
      metric: aggregate ? pl.metric : undefined,
      onBasis: basis => {
        if (!activeItem(item) || basis === pl.view) return;
        focusAfterChange.current = basis;
        chooseBasis(basis);
      },
      onMetric: metric => {
        if (!activeItem(item) || metric === pl.metric) return;
        focusAfterChange.current = metric;
        change({ metric });
      },
    });
  }
  function train() {
    const info = tramData(state);
    return h(
      "div",
      null,
      info?.rows.map(([p, result]) => h("div", { className: "lp-station", key: p }, p, h("strong", null, result))),
      hint(info?.note || "電停の情報はありません。"),
      times(),
    );
  }
  const endRef = useRef(null);
  const initial = log.length === 0 && !pending;
  const lastActive = last && !last.issue && (activeItem(last) ||
    (focusAfterChange.current && busy && !draft && !pending && last.result === committed));
  const preview = pending && request;
  const panelTitle = (pl) =>
    pl.view === "rank"
      ? "通過数ランキング"
      : pl.view === "map"
        ? "地図操作"
        : pl.view === "find"
          ? "地点候補"
          : pl.view === "filter"
            ? "属性別の通過数"
            : pl.view === "when"
              ? "日時別の通過数"
              : titles[pl.view];
  React.useLayoutEffect(() => {
    if (!open || assisted) return;
    const scroller = body.current;
    if (!scroller) return;
    // Do not scroll the editable value out of view on every keypress.
    if (scroller.querySelector(".ratio-card input:focus")) return;
    if (history || initial) {
      scroller.scrollTop = 0;
      return;
    }
    const node = endRef.current;
    if (node)
      scroller.scrollTop = Math.min(scroller.scrollHeight - scroller.clientHeight, Math.max(0, node.offsetTop - 12));
    else scroller.scrollTop = scroller.scrollHeight;
    const focus = focusAfterChange.current;
    focusAfterChange.current = null;
    if (focus) node?.querySelector('[data-adjust="' + focus + '"]')?.focus();
    node?.querySelector(".series-display .lp-options button:focus")?.scrollIntoView({ block: "nearest" });
  }, [open, log, !!pending, request?.mode, request?.issue, view, history]);
  React.useEffect(() => {
    if (error || !open || history || draft) focusAfterChange.current = null;
  }, [error, open, history, draft]);
  React.useLayoutEffect(() => {
    if (!field.current) return;
    const f = field.current;
    f.style.height = "auto";
    f.style.height = Math.min(92, Math.max(34, f.scrollHeight)) + "px";
  }, [draft]);
  function setMapHour(item, hour) {
    if (activeItem(item)) choosePoint(undefined, hour);
  }
  function componentEvidence(pl) {
    const target = pl.view === "rank" ? order(pl).slice(0, 5) : pl.places;
    const refs = [pl.date + " ・ " + timeLabel(pl) + "（" + units(pl) + "）"];
    if (pl.view === "tram") {
      refs.push("富山地方鉄道 市内電車 GTFS。直線距離（m）と発車予定（本）を表示し、乗降実績は含みません。");
    } else {
      refs.push("富山市 AI カメラの延べ通過数です。同じ人の往復も数えるため、来店人数は分かりません。");
      if (rangeMode(pl)) refs.push("終了時台を含み、欠測のある地点は集計から除きます。");
      if (pl.view === "weather") refs.push("気象庁 富山地方気象台の時別観測値");
      if (pl.view === "event") refs.push(pl.date + (pl.forecast ? " の予測" : " の実測") +
        " と前週 " + shiftDate(pl.date, -7) + " の実測を比較。");
    }
    return { locations: target.map((p) => p.displayName), refs };
  }
  function tableView(table, slot) {
    return h(
      "div",
      { className: "reply-grid" },
      h(
        "table",
        null,
        h(
          "thead",
          null,
          h(
            "tr",
            null,
            table.head.map((x, i) => h("th", { key: i }, slot?.(x, i) ?? x)),
          ),
        ),
        h(
          "tbody",
          null,
          table.rows.map((r, i) =>
            h(
              "tr",
              { key: i },
              r.map((x, j) => h("td", { key: j }, x)),
            ),
          ),
        ),
      ),
    );
  }
  function bubble(item, index) {
    const pl = item.result,
      current = lastActive && index === log.length - 1;
    const answer = item.answer,
      agent = item.mode === "agent",
      area = hasAreas(pl);
    const includeSites = !area && !item.comparison && ["chart", "compare", "filter", "when", "usual", "event"].includes(pl.view);
    const fallbackEvidence =
      !agent && !item.issue && !item.comparison && !area && pl.view !== "map" && pl.view !== "help" ? componentEvidence(pl) : null;
    const refs = answer.refs?.length > 0 ? answer.refs : fallbackEvidence?.refs || [];
    const locations = answer.locations?.length > 0 ? answer.locations : fallbackEvidence?.locations || [];
    const source = refs.length > 0;
    return h(
      "article",
      {
        key: index,
        ref: index === log.length - 1 && !pending ? endRef : null,
        className: "msg-turn",
        "data-route": item.mode,
      },
      h("div", { className: "msg-user" }, item.query),
      h(
        "div",
        { className: "msg-answer" },
        h(
          "div",
          { className: "msg-meta" },
          h("i", { "aria-hidden": "true" }),
          item.issue === "unavailable" ? "集計対象外" : item.issue ? "確認" : answer.label || (agent ? "分析・提案" : panelTitle(pl)),
        ),
        !item.issue && pl.view !== "map" && h("div", { className: "msg-condition" },
          answer.condition || condition(pl) + (includeSites ? " ・ " + siteNames(pl) : "")),
        !item.issue && item.request?.assumption && h("p", { className: "msg-assumption" }, item.request.assumption),
        answer.title && h("h3", null, answer.title),
        current && answer.proportion
          ? h(ProportionCard, { result: answer.proportion, onChange: ratio => adjustRatio(item, ratio) })
          : h("p", null, answer.body),
        item.request?.actualQuery && activeItem(item) && row(
          btn("表示する", () => submit(item.request.actualQuery)),
          btn("キャンセル", cancelChoice),
        ),
        item.request?.b3 && h(B3Choices, item.request.b3),
        item.issue && item.clarify && activeItem(item) && h(ClarificationCard, {
          request: item.request,
          onChoose: choice => resolveChoice(item, choice),
          onCancel: cancelChoice,
        }),
        current && !item.comparison && controls(item),
        answer.table &&
          tableView(
            answer.table,
            current && answer.slots
              ? (x, i) =>
                  i > 0 && i < 3
                    ? btn(
                        x,
                        () => setMapHour(item, answer.slots[i - 1]),
                        "map-hour",
                        pl.hour === answer.slots[i - 1],
                        { "aria-label": x + "を地図に表示" },
                      )
                    : x
              : null,
          ),
        current &&
          answer.slots &&
          h("small", null, "時刻を選ぶと地図が切り替わります。現在は" + pl.hour + "時台です。"),
        answer.facts?.map((s, i) => h("p", { className: "msg-fact", key: i }, s)),
        answer.advice && h("p", { className: "msg-advice" }, answer.advice),
        !current && !item.comparison &&
          !agent &&
          !area &&
          pl.places.length > 1 &&
          ["chart", "compare", "when", "filter"].includes(pl.view) &&
          h("small", null, pl.places.map((p) => name(p) + " " + fmt(read(pl, p)) + units(pl)).join(" / ")),
        source &&
          h(
            "details",
            null,
            h("summary", null, "根拠と集計条件"),
            data.synthetic && h("p", null, "検証用の合成データを表示しています。"),
            locations.length > 0 && h("p", null, locations.join(" / ")),
            refs.map((r, i) => h("p", { key: i }, r)),
          ),
        current && !item.comparison && !area && (!agent || item.request?.operation === "rate") && component(false),
        item.catchResult && h(FishingResult, { result: item.catchResult }),
      ),
    );
  }
  function component(live) {
    if (view === "home" || view === "map" || view === "help" || hasAreas(state)) return null;
    if (view === "usual") return null;
    let card;
    if (view === "rank") card = ranking();
    else if (view === "tram") card = train();
    else if (view === "event") card = festival();
    else if (view === "weather") card = h(React.Fragment, null, weather(), times());
    else if (view === "find") card = finder();
    else if (live && view === "filter") card = attrs();
    else if (live && view === "when") card = times();
    else if (live && view === "compare") card = summary();
    else card = h(React.Fragment, null, summary(), plot(live));
    return h("div", { className: "msg-widget lp-card", "data-kind": view }, card);
  }
  function previewCard(req) {
    const area = !req.issue && req.mode === "component" && hasAreas(state) ? areaAnswer(state) : null;
    return h(
      "div",
      { className: "msg-preview", ref: endRef },
      h(
        "div",
        { className: "msg-meta" },
        h("i", null),
        req.preview || (req.issue ? "条件を確認" : area?.label || (req.mode === "agent" ? "データをもとに回答" : panelTitle(state))),
        h("small", null, "入力中"),
      ),
      !req.issue &&
        h(
          "div",
          { className: "msg-condition" },
          req.context || (hasAreas(req.task) ? condition(req.task) : condition(req.task) + "　" + siteNames(req.task)),
        ),
      !req.comparison && req.mode === "component" && (area ? area.table && tableView(area.table) : component(true)),
    );
  }
  function options() {
    return h(
      "div",
      { className: "msg-options" },
      label("地図の操作"),
      h(
        "div",
        { className: "lp-prompts" },
        Object.entries(tabs).map(([v, n]) =>
          btn(n, () => tab(v), "", view === v, { key: v, disabled: v === "usual" && state.forecast }),
        ),
      ),
      !hasAreas(state) && label("観測地点"),
      !hasAreas(state) && places.map(selector),
      label("年代・性別"),
      attrs(),
      calendar(),
      metricPicker(),
      h("p", null, "選んだ条件はすぐ地図に反映されます。"),
    );
  }
  function welcome() {
    return h(
      "div",
      { className: "msg-welcome" },
      h(
        "svg",
        { viewBox: "0 0 42 42", fill: "none", "aria-hidden": true },
        h("rect", { width: 42, height: 42, rx: 13, fill: "#e8f1ff" }),
        h("path", {
          d: "M8 22h7l4-11 5 20 4-12 2 3h4",
          stroke: "#145ef1",
          strokeWidth: 2.6,
          strokeLinejoin: "round",
          strokeLinecap: "round",
        }),
      ),
      h("h3", null, "富山の街を、会話で探索。"),
      h(
        "p",
        null,
        b3Enabled ? "続けて「どっちが多い？」と送ると、B-3 が直近の表示条件から操作を選び、地図に反映します。" +
          `AIへの質問は1日30回まで、うち分析・提案は${agentRuns.dailyPerUser}回までです。`
          : selectiveDecisionsEnabled() ? "通常の操作は端末で処理します。訂正や曖昧な指定の判定、分析・提案にはAIを使います。" +
          (dailyLimit ? `AIへの質問は1日30回まで、うち分析・提案は${agentRuns.dailyPerUser}回までです。` : "")
          : dailyLimit && !legacy ? `地点や時間の変更、集計は端末で処理します。AIによる分析・提案は1日${agentRuns.dailyPerUser}回までです。`
          : dailyLimit ? "AIへの質問は1日30回まで。送信すると地図に反映します。続けて質問することもできます。"
          : "入力すると候補が表示されます。送信するか候補を選ぶと、地図に反映します。続けて「どちらがおすすめ？」とも聞けます。",
      ),
      h(
        "div",
        { className: "msg-examples" },
        h("small", null, "こんなふうに始められます"),
        [
          days.get(date).hasAttributes ? "富山駅と総曲輪の30代を12〜14時台で比較" : "富山駅と総曲輪を12〜14時台で比較",
          "駅前エリアと総曲輪エリアの13時を比較",
          "中央通りの13時は前週から何％増えた？",
          ...(index.predicted.has(index.today) ? ["今日の富山駅の予測をグラフで"] : []),
        ].map((q) => btn(q, () => submit(q), "", undefined, { key: q })),
      ),
      h("small", null, "実測 " + data.available[0] + " 〜 " + index.latest + "（欠測日あり）"),
    );
  }
  // A confirmed map selection is the entire context for assisted exploration.
  // Never feed these operations into the dialogue router or replay partial text.
  function applyAssist(next, requestRoute, applied, question) {
    return runLatest("submit", async signal => {
      if (!(next.forecast ? index.predicted : index.observed).has(next.date)) return { issue: "この日のデータはありません。" };
      if (next.assistDates) {
        const forecastDate = next.assistForecastDate;
        const dates = next.assistDates;
        if (forecastDate && (dates.length !== 2 || dates[1] !== forecastDate ||
            dates[0] !== shiftDate(forecastDate,-7) || !index.predicted.has(forecastDate)))
          return { issue: "前週の実測と比較できる予測日を選んでください。" };
        const observed = dates.filter(d => d !== forecastDate);
        const issue = validateDays(observed, index);
        if (issue) return { issue };
        if (!!next.forecast !== (next.date === forecastDate) || !dates.includes(next.date)) return { issue: "表示する日付を選んでください。" };
        await data.ensureMeasurements(observed, signal);
      }
      await data.ensure(next.date, signal);
      signal.throwIfAborted();
      if (next.age !== null && (next.forecast || next.assistForecastDate || !days.get(next.date)?.hasAttributes))
        return { issue: "この日は属性別のデータがありません。全体を選んでください。" };
      if (next.view === "rank" && !order(next).length) return { issue: "この条件で集計できる地点がありません。" };
      if (next.metric === "peak" && peak(next) == null) return { issue: "ピークを算出できません。" };
      const task = prepare({ ...next, revision: committed.revision + 1 });
      assertPlan(task, sites);
      return { task };
    }, ({ task, issue }) => {
      if (issue) { if (!open) onOpen(); setError(issue); return; }

      const card = task.view === "rank" ? "rank" : task.view === "compare" ? "compare"
        : task.metric === "peak" ? "peak" : "single";
      const routes = requestRoute ? [requestRoute, "card:" + card] : ["card:" + card];
      routes.push("source:" + (requestRoute ? "ai" : question ? "local" : "control"));
      // Record only after Results renders this revision, with its resolved peak and readings.
      pendingResult.current = { before: committed, revision: task.revision, routes, question };
      move(task, frameKey(task) !== frameKey(committed) || committed.view === "home" ? previewFrame(task) : undefined);
      applied?.();
      finish();
    });
  }
  function assistTrace(operation, question) {
    const started = performance.now();
    const requestRoute = "request:" + crypto.randomUUID();
    return () => ({
      operation, question, routes: [requestRoute],
      elapsedMs: Math.round(performance.now() - started),
    });
  }
  function assistAnalysis(operation, done) {
    const text = operation === "best" ? "出店の候補時間を教えて" : "前週との差の理由を教えて";
    const req = { mode:"agent", task:committed, operation, q:text };
    const trace = assistTrace("assist." + operation, text);
    return runLatest("submit", async signal => {
      const answer = await resolveTurn({ auth, text, req, base:committed, log:[], phase:"submit", signal,
        analysisData:import.meta.env.VITE_STRANDS_ANALYSIS === "fixed" ? data : undefined });
      if (answer.issue || !answer.tool || answer.operation !== operation)
        return { unavailable: true, body:"この条件での分析はできません。地点や時間を変更してください。" };
      await loadForAnswer(answer, "submit", signal);
      const result = fallback(answer, committed);
      return { ...result, provider:answer.provider };
    }, result => {
      testLog.record(committed, committed, {
        ...trace(), mode: "agent", provider: result.provider,
        answer: [result.title, result.body, ...(result.facts ?? []), result.advice].filter(Boolean).join("\n"),
        ...(result.unavailable ? { kind: "error", issue: "unavailable" } : { kind: "submit" }),
      });
      done(result);
    }, "analysis:" + operation, trace);
  }
  function chooseCalendar(next) {
    if (!next.assistDates) return chooseDay(next.date, next.forecast);
    cancelPending();
    setAssisted(true);
    if (!open) onOpen();
    if (committed.view==="home" || (committed.view==="when" && committed.places.length===2) || hasAreas(committed) || committed.all || committed.slots) {
      setCalendarSeed({...next,view:"home",places:[],areaIds:undefined,area:null,all:false,slots:undefined,
        baseline:undefined,metric:"sum",from:firstObservationHour(next.date),to:23});
    } else {
      applyAssist({...next,view:next.places.length===2?"compare":"chart",baseline:undefined,
        metric:next.metric==="peak"?"hour":next.metric});
    }
  }
  if (assisted) return h(AssistPanel, {
    calendarSeed, consumeSeed:()=>setCalendarSeed(undefined), chooseCalendar,
    key: String(open), plan:committed, data, actions:assistActions, busy:!!busy, error,
    apply:applyAssist, day:chooseDay, clear, cancel:cancelPending,
    onResult(revision, answer) {
      const pending = pendingResult.current;
      if (!pending || pending.revision !== revision) return;
      pendingResult.current = null;
      testLog.record(pending.before, committed, {
        kind:"manual", operation:"assist", routes:pending.routes, question:pending.question,
        comparisonDates:selectedDays(committed), answer,
      });
    },
    onInsight(question, route, result) {
      testLog.record(committed, committed, {
        kind:"submit", operation:"assist.display", question, answer:result.answer,
        routes:[route, ...result.routes], comparisonDates:result.comparisonDates,
      });
    },
    chat:publicSite ? undefined : () => {cancel(); setAssisted(false);},
    close:() => {cancel(); onClose?.();},
    analyze:assistAnalysis, recording:h(TestLogControls, { ...testLog.controls, assist: true }),
    layout:open && dailyLimit && !auth.guest && auth.token && selectiveDecisionsEnabled() &&
      allowedTeamOrigin(import.meta.env.VITE_CONVERSATION_ORIGIN ?? "") ?
      (body, signal, route) => traceLayout(body, signal,
        (request, abort) => requestLayout(auth, request, abort),
        step => testLog.record(committed, committed, { ...step, routes:[route, ...step.routes] })) : undefined,
  });
  const compose = h(
    "form",
    {
      className: "msg-compose",
      onSubmit: (e) => {
        e.preventDefault();
        if (!composing.current) submit();
      },
    },
    h(
      "div",
      { className: "lp-input" },
      h("textarea", {
        ref: field,
        value: draft,
        rows: 1,
        maxLength: 600,
        placeholder: log.length ? "続けてメッセージを入力…" : "場所や調べたいことを入力…",
        "aria-label": "メッセージ",
        enterKeyHint: "send",
        onCompositionStart: () => {
          composing.current = true;
          abortPending();
          setRequest(null);
        },
        onCompositionEnd: (e) => {
          composing.current = false;
          const text = e.currentTarget.value;
          viaText(text);
        },
        onKeyDown: (e) => {
          if (e.nativeEvent.isComposing || composing.current || e.keyCode === 229) {
            if (e.key === "Escape") e.stopPropagation();
            return;
          }
          if (e.key === "Escape" && escape()) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        },
        onChange: (e) => viaText(e.target.value, e.nativeEvent?.isComposing),
      }),
      h(
        "button",
        { type: "submit", "aria-label": "送信", disabled: !draft.trim() || activeCtrl.current?.key === "b3", title: "送信（Enter）" },
        h(
          "svg",
          {
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            strokeWidth: 2.2,
            strokeLinecap: "round",
            strokeLinejoin: "round",
            "aria-hidden": true,
          },
          h("path", { d: "M12 20V4M5 11l7-7 7 7" }),
        ),
      ),
    ),
    h(
      "div",
      { className: "msg-caption" },
      busy?.fishingSince == null && h("span", { className: "msg-provider" },
        b3Enabled && (draft || !provider) ? "B-3 は質問と直近の表示条件をAIに送信します" : provider || "入力中に表示候補を選びます"),
      busy
        ? h(
            React.Fragment,
            null,
            busy.fishingSince != null
              ? h(FishingWait, { startedAt: busy.fishingSince })
              : h("span", { className: "msg-status", "aria-live": "polite" }, busy.phase === "submit" ? "応答を取得中…" : "候補を確認中…"),
            btn("取り消し", cancelPending, "msg-cancel"),
          )
        : pending
          ? btn("取り消し", cancel, "msg-cancel")
          : null,
    ),
  );
  return h(
    "section",
    { className: "live-panel messages", "aria-label": "まちの動き" },
    h(HeaderDate, { data,plan:committed,day:chooseDay,change:chooseCalendar }),
    h(
      "header",
      null,
      h("h2", null, "まちの動き"),
      h(
        "div",
        { className: "msg-header-actions" },
        btn("入力サポート", () => { cancel(); setAssisted(true); }, "msg-tool"),
        btn("クリア", clear, "msg-clear"),
        btn(
          history ? "会話に戻る" : "条件",
          () => {
            if (pending) cancel();
            else abortPending();
            showHistory(!history);
          },
          "msg-tool",
          history,
        ),
        btn(
          "×",
          () => {
            abortPending();
            onClose?.();
          },
          "lp-close",
          undefined,
          { "aria-label": "閉じる" },
        ),
      ),
    ),
    h(TestLogControls, testLog.controls),
    h(
      "div",
      { className: "lp-body", ref: body },
      history
        ? options()
        : h(
            React.Fragment,
            null,
            initial && welcome(),
            h("div", { role: "log", "aria-label": "会話" }, log.map(bubble)),
            preview && previewCard(preview),
          ),
    ),
    error &&
      h(
        "div",
        { className: "msg-alert", role: "alert" },
        h("p", null, error),
        h(
          "div",
          { className: "msg-alert-actions" },
          btn(
            "条件を開く",
            () => {
              abortPending();
              setRequest(null);
              setError(null);
              showHistory(true);
            },
            "msg-alert-btn",
          ),
        ),
      ),
    compose,
  );
}
