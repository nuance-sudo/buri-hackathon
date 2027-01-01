import { build } from "esbuild";
import { chromium } from "../../loop/node_modules/playwright/index.mjs";

export async function panel(run, {answerability=false,responses=answerability}={}) {
  const bundle = await build({
    entryPoints:["tools/conversation-eval/assist-b/panel.jsx"],bundle:true,write:false,
    jsx:"automatic",nodePaths:["apps/web/node_modules"],minify:true,
    define:{"import.meta.env":JSON.stringify({VITE_ASSIST_ANSWERABILITY:String(answerability),VITE_ASSIST_RESPONSES_ENABLED:String(responses)})},loader:{".css":"text"},
  });
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
  try {
    const page = await browser.newPage({offline:true});
    page.setDefaultTimeout(1500);
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.clock.install({time:new Date("2026-06-13T02:00:00Z")});
    await page.clock.pauseAt(new Date("2026-06-13T02:00:05Z"));
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    await run(async (c,answers,mode="B")=>{
      const late=c.q.includes("旧応答") || c.id==="B089";
      const fault=c.q.includes("通信失敗")?"error":c.id==="B086"?"timeout":c.id==="B087"?"invalid":null;
      await page.evaluate(args=>window.start(...args),[c.base,answers,late?1100:0,fault,mode]);
      const tick=async ms=>{
        await page.clock.runFor(ms);
        // Flush React updates between timer boundaries, including pending effects.
        await page.evaluate(()=>window.capture());
      };
      const field=page.locator(".as-input input");
      const click=async selector=>{
        const el=page.locator(selector).first();
        if (!await el.count()) { await page.evaluate(()=>window.trace.missing=true); return; }
        await el.evaluate(b=>b.click());
      };
      const button=label=>click('button:has-text("'+label+'")');
      async function step(input) {
        if (input.includes("変換開始")) await field.dispatchEvent("compositionstart");
        if (input.includes("変換中止")) {
          await field.fill(""); await field.dispatchEvent("compositionend"); return;
        }
        if (input.includes("［分析を表に］")) return click('.as-insight-head button:has-text("表")');
        if (input.includes("［分析を展開］")) return click('.as-insight button[aria-expanded]');
        if (input.includes("［夕方を選択］")) return click('.as-presets button:has-text("夕方")');
        if (input.includes("［Enter］")) return field.press("Enter");
        if (input.includes("［クリア］")) return button("クリア");
        if (input.includes("［全削除］")) return field.fill("");
        if (input.includes("［Esc］")) return page.evaluate(()=>window.escapeDraft());
        if (input.includes("［パネルを閉じる］")) return click(".lp-close");
        if (input.includes("［日別の行")) return click(".as-daily button:last-of-type");
        if (input.includes("［カレンダー")) {
          await click('[aria-label="結果の日付"]'); await tick(10);
          return click('[aria-label="2026-06-11"]');
        }
        if (input.includes("［地図で")) return page.evaluate(()=>window.pick());
        if (input.includes("［Aを変更］")) return click(".as-meter button");
        if (input.includes("［Bを変更］")) return click(c.id==="B064"?'button:has-text("B を変更")':".as-meter:nth-of-type(2) button");
        if (input.includes("［北口・西")) return click('.as-options button:has-text("北口・西")');
        if (input.includes("［入力を取り消す")) return click('[aria-label="入力を取り消す"]');
        if (input.includes("［比較を解除")) return button("比較を解除");
        if (input.includes("［比較地点")) return button("比較地点を追加");
        if (input.includes("［再試行")) return button("再試行");
        const text=input.replace(/［[^］]*］/g,"").trim();
        await field.fill(text);
        if (input.includes("変換確定Enter")) await field.press("Enter");
        if (input.includes("変換確定")) await field.dispatchEvent("compositionend",{data:text});
      }
      const groups=(c.id==="B089"?"人が多い場所 → "+c.q:c.q).split(" ⇒ ");
      for (const group of groups) {
        const parts=group.split(" → ");
        for (const [i,part] of parts.entries()) {
          await step(part);
          await tick(5);
          if (i<parts.length-1) await tick(Number(part.match(/(\d+)ms/)?.[1]??(late?350:100))-5);
        }
        await tick(320); await tick(100); await tick(130); await tick(80);
        // Observe any unintended layout request after the 800 ms debounce.
        if (c.base?.comparison) await tick(300);
      }
      if (late || c.id==="B077") await tick(1200);
      if (errors.length) throw Error(errors[0]);
      return page.evaluate(()=>window.trace);
    },browser.version());
  } finally { await browser.close(); }
}
