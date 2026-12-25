import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { cases } from "./cases.mjs";
import { task,completion } from "./choices.mjs";
assert.equal(process.argv.length, 4, "Use report.mjs RESULTS_DIRECTORY OUTPUT_HTML from the repository root");
const cwd = process.cwd();
const folder = resolve(process.argv[2]);
const env = { ...process.env, STICKLER_PYTHON: process.env.STICKLER_PYTHON || ".artifacts/stickler-venv/bin/python" };
const read = file => readFileSync(file, "utf8").trim();
const rows = cases().map(({category,expected,request}) => ({
  category, expected, ...task(request).input, manual: request.history.some(h => h.manual)
}));
assert.equal(rows.length, 32);
const flags = {base:false,reverse:true,"order-only":"order","letters-only":"letters"};
const all = {};
let version, build;
for (const model of ["Q4_K_M","Q8_0"]) {
  const dir = folder+"/"+model+"/";
  const sets = all[model] = {};
  for (const [mode,flag] of Object.entries(flags)) {
    if(model === "Q8_0" && mode.endsWith("only")) continue;
    const file = dir+mode+".jsonl";
    const results = read(file).split("\n").map(JSON.parse);
    assert.equal(results.length, rows.length);
    const observations = cases(flag).map(({request}, i) => {
      const {hash, choices, question, input} = task(request);
      const {hash:actual,quant,build:b,choice,letter,elapsedMs} = results[i];
      assert.equal(actual,hash); assert.equal(quant,model); assert.ok(b);
      build ??= b; assert.equal(b,build);
      const list = choices.map(({id,description},k)=>({id,description,key:question.choices[k].value}));
      assert.equal(list.find(c=>c.key===letter)?.id,choice);
      const {messages,grammar} = completion({input,question});
      return {choice,letter,elapsedMs,list,messages,grammar};
    });
    sets[mode] = {observations};
    if(flag) {
      const score = JSON.parse(read(dir+"score-"+mode+".json"));
      const again = JSON.parse(execFileSync(process.execPath,
        ["tools/lfm/bench.mjs","score",dir+"base.jsonl",file,"--"+mode], {cwd,env,encoding:"utf8"}));
      assert.deepEqual(score,again); assert.equal(score.model,model);
      version ??= score.stickler; assert.equal(score.stickler,version);
      sets.base.stats = score.forward;
      Object.assign(sets[mode], {stats:score.reverse,changed:score.changed,both:score.bothCorrect});
    }
  }
}

function render({rows,all}) {
  const el = id=>document.getElementById(id);
  const modes={base:"通常",reverse:"順序＋英字","order-only":"順序のみ","letters-only":"英字のみ"};
  const groups={place:"地点比較",date:"日付比較",hour:"時刻比較",reference:"履歴の参照",switch:"日付変更",continue:"比較の継続",keep:"条件の維持",abstain:"確認が必要",compound:"複数条件"};
  const sec = ms => (ms/1000).toFixed(2)+" 秒";
  let model="Q4_K_M",mode="reverse",chosen=1,filter="all";
  function update() {
    const sets=all[model], base=sets.base, exp=sets[mode], s=base.stats;
    const changed=i=>base.observations[i].choice!==exp.observations[i].choice;
    const pass=(v,i)=>v.observations[i].choice===rows[i].expected;
    const view=rows.map((_,i)=>i).filter(i=>filter==="all"||filter==="diff"&&changed(i)||
      filter==="err"&&(!pass(base,i)||!pass(exp,i))||filter===rows[i].category);
    if(!view.includes(chosen)) chosen=view[0];
    el("models").innerHTML=Object.keys(all).map(m=>`<button data-value="${m}" aria-pressed="${m===model}">${m}</button>`).join("");
    const metric = (name,n,d,caption) => `<section><div>${name}</div><b>${n}</b> / ${d}<small>${caption}</small></section>`;
    el("stats").innerHTML=metric("正解が候補にある",s.included,s.requested,"操作を求めた質問")+
      metric("その中で選べた",s.selectedCorrect,s.included,"候補に正解がある質問")+
      metric("確認を選べた",s.abstainedCorrect,s.abstainRequired,"確認が必要な質問")+
      metric("全体の正解",s.correct,s.total,`誤った操作を選択 ${s.incorrectSelections} 件`);
    el("perf").textContent=`通常の初回 ${sec(s.loadRequestMs[0])}　読み込み後 ${s.warmCount} 件の中央値 ${sec(s.warmP50Ms)} ／ 95%点 ${sec(s.warmP95Ms)}`;
    el("modes").innerHTML=Object.keys(sets).slice(1).map(k=>{
      const v=sets[k];
      return `<button data-value="${k}" aria-pressed="${k===mode}"><strong>${modes[k]}を反転</strong><span>選択が変化 <b>${v.changed}</b> / 32</span><i><u style="width:${v.changed/32*100}%"></u></i><small>反転後の正解 ${v.stats.correct}件　両方正解 ${v.both}件</small></button>`;
    }).join("");
    el("contrast").textContent=({
      reverse:"候補を逆順に並べ、上から A、B、C…と振り直します。各操作の位置も英字も変わります。",
      "order-only":"英字と操作の組を保ったまま、行の順番だけを反転します。例えば A の操作は末尾に移っても A のままです。",
      "letters-only":"操作の並びを保ったまま、各行の英字だけを逆順に割り当てます。"
    })[mode]+(model==="Q8_0"?" Q8_0 で測定したのはこの条件だけです。":"");
    el("count").textContent=view.length+" 問";
    el("list").innerHTML=view.map(i=>`<button data-index="${i}" aria-pressed="${chosen===i}"><span>${String(i+1).padStart(2,"0")}</span><div>${rows[i].text}<small>${groups[rows[i].category]}${changed(i)?" ・ 選択が変化":""}</small></div><strong class="${pass(base,i)&&pass(exp,i)?"good":"bad"}">${pass(base,i)?"○":"×"} ${pass(exp,i)?"○":"×"}</strong></button>`).join("");
    if(chosen==null){el("detail").textContent="該当する質問はありません。";return}
    const r=rows[chosen], a=base.observations[chosen], b=exp.observations[chosen];
    const target=a.list.find(c=>c.id===r.expected);
    const prompt=(v,name)=>`<div><strong>${name}</strong><pre>${v.messages[1].content}</pre><code>${v.grammar}</code></div>`;
    const panel=(v,name)=>{
      const hit=v.choice===r.expected;
      return `<div class="panel"><div class="line"><strong>${name}</strong><small>${v.elapsedMs.toLocaleString()} ms</small></div>
        <div class="verdict ${hit?"good":"bad"}">${hit?"○ 正解":"× 不一致"}　選択 ${v.letter}</div>
        ${v.list.map(c=>`<div class="option ${c.id===v.choice?(hit?"yes":"no"):""}"><b>${c.key}</b><div>${c.description}${c.id===r.expected?'<em>正解</em>':""}</div></div>`).join("")}</div>`;
    };
    el("detail").innerHTML=`<div class="line"><small>質問 ${chosen+1} ／ ${groups[r.category]}</small><small>${changed(chosen)?"選んだ操作が変化":"同じ操作を選択"}</small></div>
      <h3>${r.text}</h3><small>${r.manual?"手動で地図を変更した後の履歴":"モデルに渡した履歴（末尾が現在）"}</small>
      <div class="track">${r.history.map((state,index)=>`<span>${index?"→　":""}${state.replace(/(12月\d+日\d+時)/, '<time>$1</time>')}</span>`).join("")}</div>
      <div class="target">${target?"正解　"+target.description:"候補漏れ　マルート前と中央通りを12月23日18時に比較する操作がありません。「確認」を選んでも不正解です。"}</div>
      <div class="pair">${panel(a,"通常")}${panel(b,modes[mode]+"を反転")}</div>
      <details><summary>モデルに渡した文面と出力の制約を見る</summary>
        <p>共通の指示</p><pre>${a.messages[0].content}</pre>
        <div class="pair">${prompt(a,"通常")}${prompt(b,modes[mode]+"を反転")}</div>
        <p>各欄の最後の行は llama.cpp の文法指定です。角括弧の中の英字を1文字だけ返せます。</p>
      </details>`;
    const active=el("list").querySelector('[aria-pressed=true]');
    const list=el("list");
    if(active.offsetTop<list.scrollTop||active.offsetTop+active.offsetHeight>list.scrollTop+list.clientHeight) list.scrollTop=active.offsetTop;
  }
  el("filter").innerHTML+='<optgroup label="質問の種類">'+Object.entries(groups).map(([k,v])=>`<option value="${k}">${v}</option>`).join("")+"</optgroup>";
  el("filter").onchange=e=>{filter=e.target.value;update()};
  for (const id of ["models","modes","list"]) el(id).onclick=e=>{
    const btn=e.target.closest("button"); if(!btn)return;
    if(id==="models"){model=btn.dataset.value;if(!all[model][mode])mode="reverse"}
    else if(id==="modes")mode=btn.dataset.value;
    else chosen=Number(btn.dataset.index);
    update();
    el(id).querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
  };
  update();
}
const data = JSON.stringify({rows,all}).replaceAll("<","\\u003c");
const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>勘ぶり。｜小型モデルの候補選択を試す</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#193647;background:#f2f5f5;font:15px/1.65 -apple-system,BlinkMacSystemFont,"Yu Gothic UI","Hiragino Kaku Gothic ProN",sans-serif;font-variant-numeric:tabular-nums}main,header>div{width:min(1100px,92%);margin:auto}
header{background:#123547;color:#fff;padding:34px 0 37px;border-top:6px solid #38c6b5}header small{color:#86e0d2;letter-spacing:.13em;font-weight:700}h1,h2,h3,p{margin:0;text-wrap:pretty}h1{font-size:clamp(24px,4vw,38px);margin:12px 0 6px;letter-spacing:.015em}header p{color:#def0f3;max-width:820px}
h2{font-size:20px}h2 span{font-size:15px;margin-right:12px;color:#0d7b79}h3{font-size:21px;margin:10px 0}main{padding-bottom:40px}main>p{color:#506776;font-size:14px;margin:5px 0 12px}main>h2,main>.line{margin-top:29px}button,select{font:inherit;color:inherit;background:white;border:1px solid #cedbdd;border-radius:9px;cursor:pointer}button:hover,button:focus-visible{border-color:#087d76;background:#eefaf7}button:focus-visible,select:focus-visible{outline:2px solid #0c786f;outline-offset:-3px}
.line,#models,.track{display:flex;flex-wrap:wrap;align-items:center;gap:8px}.line{justify-content:space-between}#models button,select{font-weight:600;font-size:14px;padding:6px 12px}#models button[aria-pressed=true]{background:#113d4d;color:white}
small{display:block;color:#526d78;font-size:12px}#stats,#modes,.layout,.pair{display:grid;gap:12px;grid-template-columns:repeat(4,1fr)}#stats{margin:12px 0 6px}section,#detail,aside,details{background:#fff;border:1px solid #dce5e5;border-radius:13px;padding:17px}section{font-size:14px}section b,#modes b{font-size:29px;font-weight:680;letter-spacing:-.04em}section:last-child{color:white;background:#0c6d6a}section:last-child small{color:white}
#perf,#contrast{font-size:13px}#modes{grid-template-columns:repeat(auto-fit,minmax(235px,1fr));margin:11px 0}#modes button{text-align:left;padding:12px 16px}#modes button[aria-pressed=true]{border-color:#087f78;box-shadow:0 0 0 1px #087f78 inset;background:#e5f8f4}
#modes span{display:block;font-size:13px}#modes b{font-size:22px}i,u{display:block;border-radius:5px;height:6px}i{background:#dce7e7;margin:5px 0 8px}u{background:#157e77}
.layout{grid-template-columns:31% 1fr;align-items:start}aside{padding:12px}aside small{margin:5px}#list{max-height:508px;overflow:auto;position:relative}#list button{font-size:14px;text-align:left;padding:10px 6px;display:grid;width:100%;grid-template-columns:auto 1fr auto;gap:9px;align-items:center;border:0;border-bottom:1px solid #e1e7eb;border-radius:3px}#list small{margin:2px 0 0}#list button[aria-pressed=true]{background:#e1f4f1;box-shadow:inset 3px 0 0 #087f78}#list span{font-size:12px;color:#59717b}#list strong{white-space:nowrap}
.good{color:#046561}.bad{color:#a14423}.track{font-size:14px;margin:4px 0 12px}.target{font-size:14px;background:#edf4f6;padding:10px;border-radius:7px;font-weight:600}.pair{grid-template-columns:1fr 1fr;margin-top:18px;gap:16px}.panel{min-width:0}.verdict{margin:5px 0;font-size:14px;font-weight:600}
.option{display:flex;gap:9px;align-items:baseline;padding:9px 8px;font-size:14px;border-bottom:1px solid #e2eaec}.option b{font-family:monospace}.yes,.no{border-radius:6px;font-weight:600}.yes{background:#def5ed;color:#055f58}.no{background:#ffede3;color:#8d3919}em{font-size:11px;font-style:normal;display:inline-block;margin-left:5px;background:#0d706b;padding:1px 5px;color:#fff;border-radius:4px}
details{margin-top:22px;font-size:13px}summary{cursor:pointer;font-weight:600}details p{margin-top:10px;color:#476170}footer{margin-top:14px;color:#5c7280;font-size:12px}
@media(max-width:780px){#stats{grid-template-columns:1fr 1fr}.layout{grid-template-columns:1fr}#list{max-height:195px}#modes{grid-template-columns:1fr}#modes button{display:grid;grid-template-columns:1fr auto;align-items:center;padding:9px 12px}#modes i,#modes small{grid-column:1/-1}section{padding:12px}#detail{padding:14px}#stats{gap:7px}header{padding:24px 0}h2{font-size:18px}}
@media(max-width:555px){.pair{grid-template-columns:1fr}.panel+.panel{border-top:2px solid #d9e3e5;padding-top:14px}.option{padding:7px}.track{line-height:1.8}section{font-size:13px}#models{margin-top:4px}}
pre,code{font:13px/1.65 monospace;white-space:pre-wrap;overflow-wrap:anywhere}pre{background:#f2f5f5;padding:8px}code{color:#085950}.pair>div{min-width:0}
.track time{white-space:nowrap}.track span{max-width:100%}
@media(max-width:555px){.track{flex-direction:column;align-items:flex-start;gap:2px}}
</style></head>
<body><header><div><small>勘ぶり。　／　会話地図の実験　　LFM2.5-350M</small>
<h1>小型モデルの候補選択を試す</h1>
<p>「どっちが多い？」。直前に変えたのが場所か、日付か、時刻かで、比べたいものは変わります。履歴から操作の候補を作り、モデルがふさわしい操作を選べるか、合成した32問で試しました。</p></div></header>
<main>
<div class="line"><h2><span>01</span>通常の並びで、どこまで選べたか</h2><div id="models" role="group" aria-label="量子化方式"></div></div>
<div id="stats" aria-live="polite"></div><p id="perf"></p>
<h2><span>02</span>見せ方で、選んだ操作は変わるか</h2>
<p>同じ質問と履歴で、候補の順序や英字を入れ替えました。選んだ操作の意味で比べます。条件を選ぶと、下の一覧で回答を見比べられます。</p>
<div id="modes" role="group" aria-label="候補の見せ方"></div><p id="contrast"></p>
<h2><span>03</span>ひとつの質問を追ってみる</h2>
<p>英字を1文字だけ返すように制限すると、常に候補のどれかが返ります。それでも、質問に合わない操作を選ぶことや、そもそも正解が候補にないことがあります。</p>
<div class="layout"><aside><div class="line"><select id="filter" aria-label="絞り込み"><option value="all">すべての質問</option><option value="diff">選択が変化</option><option value="err">どちらかで不正解</option></select><small id="count"></small></div>
<small>左が通常、右が反転後。○ 正解 ／ × 不一致</small><div id="list" aria-label="質問一覧"></div></aside><article id="detail" aria-live="polite"></article></div>
<details open><summary>実験の条件と読み方</summary>
<p>32問は毎回、用意した履歴から始めます。前のモデル出力は次の質問に引き継ぎません。採点対象は1回の操作選択です。公開アプリの回答精度、地図更新、会話完遂率は測っていません。</p>
<p>文面を読む前に、履歴を使って候補を作ります。例えば、同じ日・時刻・年代で地点だけが変われば、2地点の比較を加えます。地図を手動で変えると、それ以前の履歴を外します。候補にない操作や対象が曖昧な質問では、確認を選べます。</p>
<p>全体の正解には適切な確認を含めます。誤った操作を選んだ件数には、不要な確認を含めません。質問32は地点・日付・時刻の指定を組み合わせた例で、候補が足りない影響を調べるために入れました。</p>
<p>LiquidAI LFM2.5-350M の重みを2種類の精度で量子化。llama.cpp ${build}、ローカルの x86_64 CPU で生成・入力処理ともに2スレッド、温度0、最大1トークン。各条件を1回ずつ測定しました。初回は重みの読み込みを含みます。並行して Arm 向けビルドも行ったため、負荷の影響を受ける可能性があります。</p>
<p>時間はローカルHTTPの往復を含みます。この実験では AWS への配備や Decisions API の呼び出しは行っていません。AWS 上での応答時間は未測定です。</p></details>
<footer>勘ぶり。　／　合成質問32問 ・ Stickler ${version} で操作IDの完全一致を採点 ・ 表示の切り替えに通信は不要です。</footer>
</main><script>(${render.toString()})(${data})</script></body></html>`;
const path = resolve(process.argv[3]);
writeFileSync(path,html,{flag:"wx"});
console.log(path);
