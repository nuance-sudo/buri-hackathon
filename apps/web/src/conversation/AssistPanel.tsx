import { useRef, useState, useLayoutEffect, type ReactNode, type RefObject } from "react";
import type { Location } from "../../../../src/contracts/models.js";
import { cardNames, type Card, type Suggestion } from "../../../../src/conversation/assist.js";
import { shiftDate } from "../../../../src/conversation/calendar.js";
import { firstObservationHour } from "../../../../src/conversation/time.js";
import { interpretDraft, nameOf } from "./assist-draft.js";
import { readTools, rangeMode } from "./read-tools.js";
import { selectHour, type SharedSelection as Plan } from "./selection-state.js";
import { labels, type DemoData } from "./snapshot.js";
import styles from "./assist.css?inline";

type Answer = { title?: string; body: string; advice?: string; facts?: string[]; provider?: string };
type Hint = Suggestion & { requestRoute?: string };
type Props = {
  data: DemoData; plan: Plan; busy: boolean; error?: string;
  recording?: ReactNode;
  apply(next: Plan, requestRoute?: string): void;
  day(date: string, forecast?: boolean): void;
  suggest?: (text: string, done: (s: Hint) => void) => void;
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
const dateLabel = (p: Plan) => p.date.replaceAll("-", "/") + (p.forecast ? " 予測" : " 実測");
const ageLabel = (p: Plan) => p.age === null ? "全体" : "推定" + labels[p.age];
const cards = Object.keys(cardNames) as Card[];
const samples = ["マルート前と駅の北側を比較", "総曲輪の若い人の人通り", "マルート前の午後", "何時が一番多い？", "明日の富山駅の人通り"];

type Edits = { card?: Card; age?: number | null; time?: string; places?: (Location | undefined)[] };
function withTime(p: Plan, value: string): Plan {
  const [from, to] = value.split("-").map(Number);
  if (to == null) return { ...selectHour(p, from), from: firstObservationHour(p.date), to: 23 };
  return { ...p, metric: "sum", hour: from, from, to, slots: undefined, baseline: undefined };
}
function timeOptions(p: Plan) {
  const first = firstObservationHour(p.date);
  return <>
    <option value={first + "-23"}>終日合計</option>
    <option value={first + "-11"}>午前合計</option>
    <option value="12-23">午後合計</option>
    {hoursOf(p).map(h => <option key={h} value={h}>{h}時台</option>)}
  </>;
}
const ageOptions = <><option value="">全体</option>{labels.map((label,i) => <option key={i} value={i}>{label}</option>)}</>;
const toAge = (s: string) => s === "" ? null : Number(s);

export function AssistPanel({ data, plan, busy, error, actions, apply, day, suggest, analyze, cancel, close, chat, clear, recording }: Props) {
  const [text, setText] = useState("");
  const [composition, setComposition] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [overrides, set] = useState<Edits>({});
  const [hint, setHint] = useState<Hint>();
  const [answer, setAnswer] = useState<Answer>();
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const { sites, calendar } = data;
  const draft = interpretDraft(text, plan, sites, calendar);
  const card = overrides.card ?? draft.card;
  const rank = card === "rank";
  const count = rank ? 0 : card === "compare" ? 2 : 1;
  const places = Array.from({ length: count }, (_, i) => overrides.places?.[i] ??
    (draft.groups[i]?.length === 1 ? draft.groups[i][0] : undefined));
  const slot = places.findIndex(p => !p);
  const age = overrides.age === undefined ? draft.plan.age : overrides.age;
  const p = { ...(overrides.time ? withTime(draft.plan, overrides.time) : draft.plan), age };
  const askAge = draft.askAge && overrides.age === undefined;
  const askTime = draft.askTime && !overrides.time;
  const problem = draft.issue || (p.forecast && (askAge || age !== null) ? "予測は全体のみです。属性を全体に変更してください。" : "");
  const ready = !problem && !askAge && !askTime;
  const used = places.filter((s): s is Location => !!s);
  const canShow = ready && used.length === count && new Set(used).size === count;
  const active = plan.view !== "home" && !plan.areaIds && !plan.all && !plan.slots;
  function edit(patch: Edits) { cancel(); set(old => ({ ...old, ...patch })); }
  function type(value: string) {
    setComposition(undefined);
    cancel(); setText(value); setEditing(!!value.trim()); setHint(undefined); setAnswer(undefined);
    // Preserve a hand-picked camera while its phrase stays unchanged.
    const next = interpretDraft(value, plan, sites, calendar);
    const continuing = value.trim() && (!text || value.startsWith(text) || text.startsWith(value));
    set(old => ({
      ...(continuing && next.card === draft.card && {card:old.card}),
      ...(continuing && next.askAge === draft.askAge && next.plan.age === draft.plan.age && {age:old.age}),
      ...(continuing && next.askTime === draft.askTime && timeLabel(next.plan) === timeLabel(draft.plan) && {time:old.time}),
      places: old.places?.map((site,i) => {
        if (!value.trim()) return undefined;
        const group = draft.groups[i];
        if (continuing && !group && !next.groups[i]) return site;
        return group && site && group.includes(site) && group.map(s => s.locationId).join() === next.groups[i]?.map(s => s.locationId).join()
          ? site : undefined;
      }),
    }));
  }
  function show(chosen: Location[], last: Edits = {}) {
    const next = last.time ? withTime(p,last.time) : p;
    const adjusted = last.age === undefined ? next : { ...next, age:last.age };
    if (composing.current || draft.issue || (adjusted.forecast && adjusted.age !== null) || (askAge && last.age === undefined) ||
        (askTime && !last.time) || chosen.length !== count || new Set(chosen).size !== count) return;
    apply({ ...adjusted, places: chosen, view: rank ? "rank" : count === 2 ? "compare" : "chart",
      metric: card === "peak" ? "peak" : adjusted.metric }, hint?.requestRoute);
  }
  function resolveField(patch: Edits) {
    edit(patch);
    if (slot < 0 && (askAge || askTime)) show(used,patch);
  }
  function choose(site: Location, i: number) {
    if (i < 0 || used.includes(site)) return;
    const selected = places.slice();
    selected[i] = site;
    if (ready && selected.every((s): s is Location => !!s)) show(selected);
    else edit({ places: selected });
  }
  useLayoutEffect(() => {
    actions.current = {
      pick(site) {
        if (!editing || slot < 0) return false;
        if (!composing.current) choose(site, slot);
        return true;
      },
      escape() {
        if (!editing && !busy && !answer && !error) return false;
        type(""); return true;
      },
    };
    return () => { actions.current = null; };
  });

  const picks = draft.groups[slot] ?? [];
  const suggested = sites.filter(s => s.locationId === (slot === 1 ? hint?.second : hint?.first));
  const partial = sites.filter(s => nameOf(s).includes(text.trim().split("と").at(-1)!));
  const popular = ["09","04","17","20"].flatMap(id => sites.filter(s => s.locationId === id));
  const options = [...new Set([...suggested, ...picks, ...partial, ...popular, ...sites])].filter(s => !used.includes(s));
  const editPlaces = (next: (Location | undefined)[]) => {
    type(""); setEditing(true);
    set({ card: next.length === 2 ? "compare" : "single", places: next, age: plan.age,
      time: rangeMode(plan) ? plan.from + "-" + plan.to : String(plan.hour) });
    input.current?.focus();
  };
  const preview = ready && (rank || used.length > 0) &&
    (p.forecast ? data.predictions.has(p.date) : data.days.has(p.date));
  const stage = editing ? "draft" : active ? "result" : "start";
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { body.current?.scrollTo(0,0); }, [stage, error]);
  return <section className="live-panel as-panel" aria-label="入力サポート" data-stage={stage}>
    <style>{styles}</style>
    <header>
      <h2>{editing ? "プレビュー" : active ? "地図に表示中" : "人通りを調べる"}</h2>
      {editing && <small>確定すると地図に反映</small>}
      {chat && <button onClick={chat}>会話に戻る</button>}
      {(active || editing) && <button onClick={clear}>クリア</button>}
      <button className="lp-close" aria-label="閉じる" onClick={close}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m5 9 7 7 7-7"/></svg>
      </button>
    </header>
    <div className="as-input">
      <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M15 15l6 6"/></svg>
      <input ref={input} value={composition ?? text} maxLength={160} aria-label="人通りを調べる"
        placeholder={active && !editing ? "別の場所や時間を調べる" : "例　マルート前と北口の20代"}
        onCompositionStart={() => { composing.current = true; cancel(); }}
        onCompositionEnd={e => { composing.current = false; type(e.currentTarget.value); }}
        onChange={e => composing.current ? setComposition(e.target.value) : type(e.target.value)}
        onKeyDown={e => { if (e.key === "Enter" && !busy && editing && canShow &&
          !composing.current && !e.nativeEvent.isComposing && e.keyCode !== 229) show(used); }}/>
      {editing && <button aria-label="入力を取り消す" onClick={() => type("")}>×</button>}
      {editing && slot < 0 && <button className="lp-apply" title={cardNames[card]+"を見る"}
        disabled={!canShow || busy || composition !== undefined} onClick={() => show(used)}>地図に表示</button>}
    </div>
    <div ref={body} className="lp-body">
      {recording}
      {error && <p className="as-warn" role="alert">{error}</p>}
      {busy && <div className="lp-row" role="status">読み込み中…<button onClick={cancel}>中止</button></div>}
      {editing ? <>
        <div className="as-builder">
          <div className="as-fields">
            <div className="as-tabs">{cards.map(c => <button key={c} aria-pressed={card === c}
              onClick={() => edit({ card: c })}>{({single:"地点",compare:"比較",peak:"ピーク",rank:"順位"})[c]}</button>)}</div>
            {problem && <p className="as-warn">{problem}</p>}
            {!rank && <div className="as-pair">{places.map((site,i) =>
              <label key={i}>{badge(i)}<select aria-label={"地点" + (i ? "B" : "A")} value={site?.locationId ?? ""}
                onChange={e => choose(sites.find(s => s.locationId === e.target.value)!, i)}>
                <option value="" disabled>地点を選択</option>
                {sites.map(s => <option key={s.locationId} value={s.locationId} disabled={used.includes(s) && site !== s}>{nameOf(s)}</option>)}
              </select></label>)}</div>}
            {slot >= 0 && <><p className="as-label">{count === 2 && slot ? "比較する地点" : "観測地点"}を選択 · 地図からも選べます</p>
              <div className="as-options">{options.slice(0, picks.length || 4).map(s =>
                <button key={s.locationId} onClick={() => choose(s,slot)}>{nameOf(s)}</button>)}</div></>}
          </div>
          <div className="as-details">
            {askAge && <><p className="as-label">年代か性別を1つ選択</p><div className="as-options">
              {["10代","20代","30代","全体"].map(label => <button key={label} onClick={() => resolveField({age: label === "全体" ? null : labels.indexOf(label)})}>{label}</button>)}
            </div></>}
            {askTime && <><p className="as-label">集計する時間帯を選択</p><div className="as-options">
              {[["午前",firstObservationHour(p.date)+"-11"],["午後","12-23"],["夕方","16-18"],["夜","19-23"]].map(([l,v]) =>
                <button key={v} onClick={() => resolveField({ time:v })}>{l} {v.replace("-", "〜")}時台</button>)}
            </div></>}
            <div className="as-controls">
              <span>{dateLabel(p)}</span>
              <select aria-label="入力の時間帯" value={askTime ? "" : "current"} onChange={e => resolveField({time:e.target.value})}>
                <option value={askTime ? "" : "current"} disabled>{askTime ? "時間帯" : timeLabel(p)}</option>{timeOptions(p)}
              </select>
              <select aria-label="入力の属性" value={askAge ? "?" : age ?? ""} onChange={e => resolveField({age:toAge(e.target.value)})}>
                {askAge && <option value="?" disabled>属性</option>}{ageOptions}
              </select>
            </div>
            {preview && <DraftReadout {...{data,p,places,card}}/>}
          </div>
        </div>
        {suggest && text.trim() && <div className="as-ai">
          <button disabled={busy} onClick={() => { if (!composing.current) { setHint(undefined); suggest(text, setHint); } }}>AIで候補を補う</button> <small>入力文を送信 · 1回分</small>
          {hint && <div className="as-options">{hint.card !== "none" && <button onClick={() => edit({card:hint.card as Card})}>{cardNames[hint.card]}</button>}
            {sites.filter(s => [hint.first,hint.second].includes(s.locationId)).map(s =>
              <button key={s.locationId} disabled={used.includes(s) || slot < 0} onClick={() => choose(s,slot)}>{nameOf(s)}</button>)}
            {hint.card === "none" && hint.first === "none" && hint.second === "none" && "該当する候補なし"}</div>}
        </div>}
      </> : active ? <>
        <div className="as-summary"><Results {...{data,plan,apply,day,editPlaces}} /></div>
        {!plan.forecast && analyze && plan.view !== "rank" && plan.metric !== "peak" &&
          <div className="as-ai"><b>詳しく調べる</b> <small>{data.synthetic ? "合成データ" : "AI利用枠を使用"}</small>
            <div className="as-options">{(["explain","best"] as const).map(op => <button key={op} disabled={busy}
              onClick={() => {setAnswer(undefined); analyze(op,setAnswer);}}>{op === "best" ? "出店の候補時間" : "前週との差を分析"}</button>)}</div>
            {answer && <div role="status"><small>{answer.provider}</small><h3>{answer.title}</h3><p>{answer.body}</p>
              {answer.facts?.map((f,i) => <p key={i}>{f}</p>)}<p>{answer.advice}</p></div>}
          </div>}
      </> : <>
        <div className="as-samples">
          <button onClick={() => editPlaces([undefined,undefined])}>地図から2地点を選ぶ</button>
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
      return <div className="as-reading" key={i}>
        {ranked ? <b>{i+1}位</b> : badge(i)}
        <span>{s ? nameOf(s) : "選択待ち"}</span>
        <i aria-hidden="true"><i style={{width: (values[i] ?? 0)/max*100+"%", background:!ranked && i ? "var(--as-b)" : "var(--ac)"}}/></i>
        <b>{value === undefined ? "—" : value === null ? "欠測" : fmt(value)+(card === "peak" ? "件" : metricUnit(p))}</b>
      </div>;
    })}
    {!rows.length && "集計できる地点なし"}
  </div>;
}

type ResultProps = Pick<Props,"plan"|"data"|"apply"|"day"> & {editPlaces(s: (Location|undefined)[]): void};
function Results({ plan: p, data, apply, day, editPlaces }: ResultProps) {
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
  const prev = shiftDate(p.date, -1), next = shiftDate(p.date, 1);
  const canDay = (d:string) => (p.forecast ? data.calendar.predicted : data.calendar.observed).has(d);
  const hours = hoursOf(p);
  const hourly = hours.map(h => sites.slice(0,2).map(s => read(p,s,h)));
  const high = Math.max(1,...hourly.flat().map(v => v ?? 0));
  const ageAvailable = !p.forecast && data.days.get(p.date)?.hasAttributes;
  return <>
    <div className="as-summary-controls">
      <div className="lp-row as-sub"><b>{ranked ? "通過数ランキング" : sites.length === 2 ? "2地点の比較" : "時間別の人通り"}</b>
        <small>{data.synthetic ? "合成データ · " : ""}{p.forecast ? "予測" : "実測"} · {ageLabel(p)}</small></div>
      <div className="as-dates"><button disabled={!canDay(prev)} onClick={() => day(prev, !!p.forecast)}>‹ 前日</button>
        <input type="date" aria-label="結果の日付" value={p.date} onChange={e => e.target.value && day(e.target.value)}/>
        <button disabled={!canDay(next)} onClick={() => day(next, !!p.forecast)}>翌日 ›</button></div>
      <div className="as-controls">
        <select aria-label="結果の時間帯" value="current" onChange={e => apply(withTime(p,e.target.value))}>
          <option value="current" disabled>{timeLabel(p)}</option>{timeOptions(p)}
        </select>
        <select aria-label="結果の属性" disabled={!ageAvailable} value={p.age ?? ""}
          onChange={e => apply({...p,age:toAge(e.target.value)})}>{ageOptions}</select>
      </div>
    </div>
    <div className="as-result" role="status">
      <small>{p.metric === "peak" ? "最多の時間帯 · " : ""}{timeLabel(p)}の延べ通過数</small>
      <strong>{!sites.length ? "集計できる地点なし" : ranked ? nameOf(sites[0])+" が最多" : sites.length === 2 ? diff
        : a == null ? "この時間は欠測" : nameOf(sites[0])+"　"+fmt(a)+unit}</strong>
      {sites.map((s,i) => <div className="as-meter" key={s.locationId}>
        <div className="lp-row">{ranked ? <button onClick={() => apply({...p,view:"chart",places:[s],area:null})}>{i+1}　{nameOf(s)}</button>
          : <button title={s.displayName} onClick={() => editPlaces(sites.map((v,j) => i === j ? undefined : v))}>{badge(i)}{nameOf(s)} ▾</button>}
          <b>{fmt(values[i])}{values[i] != null && unit}</b></div>
        <div><i style={{width:((values[i] ?? 0)/max*100)+"%",background:i===1?"var(--as-b)":"var(--ac)"}}/></div>
      </div>)}
    </div>
    {!ranked && <div className="as-history">
      <div className="lp-row as-sub"><b>時間別の推移</b><small>棒を選んで時刻を変更</small></div>
      <div className="as-plot">{hours.map((h,i) => {
        const label = h+"時台 "+hourly[i].map((v,j) => nameOf(sites[j])+" "+fmt(v)+(v == null ? "" : "件")).join("、");
        return <button key={h} title={label} aria-label={label}
          aria-pressed={rangeMode(p) ? h >= p.from && h <= p.to : h === p.hour}
          onClick={() => apply(withTime(p,String(h)))}>
          {hourly[i].map((v,j) => <i key={j} style={{height:v == null ? 0 : Math.max(1, v/high*100)+"%", background:j?"var(--as-b)":"var(--ac)"}}/>)}
          {((h%4===0 && h!==hours[0]+1) || i===0 || h===23) && <span>{h}</span>}
        </button>;
      })}</div>
      <div className="as-options">
        {sites.length === 2 ? <button onClick={() => apply({...p,places:[sites[0]],view:"chart"})}>比較を解除</button>
          : <button onClick={() => editPlaces([sites[0],undefined])}>＋ 比較地点を追加</button>}
        {!p.forecast && canDay(prev) && <Prior {...{p,prev,data}}/>}
      </div>
    </div>}
    <p className="as-note">同じ人の往復も含みます。欠測は0件と区別します。{p.forecast && "予測は全体のみです。"}</p>
  </>;
}

function Prior({p,prev,data}:{p:Plan;prev:string;data:DemoData}) {
  const [open,setOpen] = useState(false);
  const [summary,setSummary] = useState("");
  useLayoutEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    const { read } = readTools(data);
    data.ensureMeasurements([prev],ctrl.signal).then(() => {
      if (ctrl.signal.aborted) return;
      const before = p.places.map(s => read({...p,date:prev},s));
      const now = p.places.map(s => read(p,s));
      if ([...before,...now].some(v => v == null) || p.hour < firstObservationHour(prev)) {
        setSummary("同じ条件のデータがそろっていません。"); return;
      }
      const pair = before.length === 2;
      const measure = (v:(number|null)[]) => pair ? Math.abs(v[0]!-v[1]!) : v[0]!;
      const change = Math.round((measure(now)-measure(before))*10)/10;
      const unit = metricUnit(p);
      setSummary(prev+" の同じ時間帯の"+(pair?"地点間の差":"通過数")+"は "+fmt(Math.round(measure(before)*10)/10)+unit+
        "。"+(!change ? "前日と同じです。" : "前日より "+fmt(Math.abs(change))+unit+
          (pair ? change > 0 ? "広がりました。" : "縮まりました。" : change > 0 ? "増えました。" : "減りました。")));
    }).catch(() => { if (!ctrl.signal.aborted) setSummary("前日を取得できませんでした。"); });
    return () => ctrl.abort();
  }, [open,p,prev,data]);
  return <><button aria-expanded={open} onClick={() => {setSummary("");setOpen(!open);}}>{open?"前日との差を閉じる":"前日との差も見る"}</button>
    {open && <p role="status" className="as-prior">{summary || "前日を読み込み中…"}</p>}</>;
}
