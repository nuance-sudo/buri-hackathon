import assert from "node:assert/strict";
import { build } from "esbuild";
import { resolve } from "node:path";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "../loop/node_modules/playwright/index.mjs";
import { testLogRequest } from "../../dist/conversation/test-log.js";

const decisionsOnly = process.argv.includes("--decisions-only");
const { outputFiles } = await build({
  entryPoints: ["tools/assist/log-fixture.jsx"],
  nodePaths: ["apps/web/node_modules"],
  jsx: "automatic",
  bundle: true,
  write: false,
  minify: true,
  outdir: ".artifacts/assist",
  plugins: [
    {
      name: "inline",
      setup(b) {
        b.onResolve({ filter: /\.css\?inline$/ }, (file) => ({
          path: resolve(file.resolveDir, file.path.split("?")[0]),
          namespace: "inline",
        }));
        b.onLoad({ filter: /.*/, namespace: "inline" }, (file) => ({
          contents: readFileSync(file.path, "utf8"),
          loader: "text",
        }));
      },
    },
  ],
  define: {
    "import.meta.env": JSON.stringify({
      VITE_PUBLIC_SITE: "true",
      VITE_ASSIST_ANSWERABILITY: "true",
      ...(!decisionsOnly && {VITE_ASSIST_RESPONSES_ENABLED:"true"}),
      VITE_CONVERSATION_TRACE: "true",
      VITE_CONVERSATION_ORIGIN: "https://a.b.lambda-web.ap-northeast-1.on.aws",
    }),
  },
});
mkdirSync(".artifacts/assist", { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
});
try {
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><body></body>",
      }),
    );
    const button = (name) => page.getByRole("button", { name, exact: true });
    const field = page.getByLabel("人通りを調べる");
    const start = async (query) => {
      await page.goto("https://fixture.invalid/" + query);
      await page.addStyleTag({
        content:
          "body{font-family:sans-serif;margin:0;max-width:430px;height:800px} *{box-sizing:border-box}" +
          readFileSync("apps/web/src/conversation/conversation.css", "utf8") +
          outputFiles.find((f) => f.path.endsWith(".css")).text,
      });
      await page.addScriptTag({
        content: outputFiles.find((f) => f.path.endsWith(".js")).text,
      });
      await field.waitFor().catch((e) => {
        console.error(errors);
        throw e;
      });
      assert.equal(await button("会話に戻る").count(), 0);
      assert.equal(await page.getByLabel("メッセージ").count(), 0);
    };
    const steps = async (n) => {
      await page.waitForFunction(
        (count) =>
          window.logs.filter((r) => r.action === "append").length >= count,
        n,
      );
      const rows = await page.evaluate(() => window.logs);
      assert.doesNotMatch(
        JSON.stringify(rows),
        /fixture-token|private@example|未送信/,
      );
      return rows
        .map((row) => testLogRequest.parse(row))
        .filter((r) => r.action === "append")
        .map((r) => r.payload);
    };
    await start("");
    await button("記録を終了").waitFor();
    if (decisionsOnly) {
      await field.fill("マルート前とマリエ富山を比較");
      await page.locator(".as-result .as-meter").nth(1).waitFor();
      assert.deepEqual(await page.evaluate(()=>window.layouts),[]);
      await field.fill("この２つって何時ごろに一番差が開くの？");
      await page.getByText(/追加分析は休止中/).waitFor();
      const calls = await page.evaluate(()=>window.layouts);
      assert.equal(calls.length,1);
      assert.equal(calls[0].answerability,true);
      assert(!("responses" in calls[0]) && !("context" in calls[0]));
      const records = await steps(3);
      assert.deepEqual(records.at(-1).before, records.at(-1).after);
      assert.equal(records[1].provider,"Decisions");

      const ambiguous = "昨日の総曲輪、何かあった？";
      const search = button("イベントを探す");
      const why = button("人通りの変化を見る");
      const schedule = page.locator(".as-events").getByText(/開催情報/);
      const changes = page.locator(".as-events").getByText(/人通りの変化と周辺イベント/);
      const checkCalls = async (sent) => {
        const request = {method:"POST",body:{eventInquiry:true,phase:"submit",text:ambiguous}};
        assert.deepEqual(await page.evaluate(()=>[window.inquiries,window.layouts]),[sent?[request]:[],[]]);
      };
      const ask = async (reply, query = "") => {
        await start(query);
        await page.evaluate(value=>{window.eventReply=value;},reply);
        await field.fill(ambiguous);
      };
      for (const reply of ["search","why"]) {
        await ask(reply);
        await (reply==="search" ? schedule : changes).waitFor();
        assert.equal(await search.getAttribute("aria-pressed"),String(reply==="search"));
        assert.equal(await why.getAttribute("aria-pressed"),String(reply==="why"));
        await (reply==="search" ? why : search).click();
        await (reply==="search" ? changes : schedule).waitFor();
        await checkCalls(true);
      }
      for (const [reply,query] of [["failure",""],["clarify",""],["search","?guest"],["search","?exhibition"]]) {
        await ask(reply,query);
        await page.getByText(reply==="failure" ? /判定できませんでした/ : /何を調べますか/).waitFor();
        if (query) await page.waitForTimeout(400); // Past the 300 ms debounce.
        assert.equal(await page.locator(".as-events").count(),0);
        await why.click();
        await changes.waitFor();
        await checkCalls(!query);
      }
      await start("");
      for (const [question,result] of [["今週末、総曲輪で何かある？",schedule],["昨日なんで人が多かったの？",changes]]) {
        await field.fill(question);
        await result.waitFor();
        await page.waitForTimeout(400);
        await checkCalls(false);
      }
      await start("");
      await field.dispatchEvent("compositionstart");
      await field.fill(ambiguous);
      await page.waitForTimeout(400);
      await checkCalls(false);
      await field.dispatchEvent("compositionend");
      await why.click();
      await changes.waitFor();
      await page.waitForTimeout(400);
      await checkCalls(false);
      await field.fill(ambiguous+" private@example.org");
      await page.getByText(/判定できませんでした/).waitFor();
      await checkCalls(false);
      for (const edit of [false,true]) {
        await ask("delay");
        await page.waitForFunction(()=>!!window.releaseInquiry);
        if (edit) await field.fill("マルート前とマリエ富山を比較");
        else await why.click();
        const current = edit ? page.locator(".as-result .as-meter").nth(1) : changes;
        await current.waitFor();
        await page.evaluate(()=>{
          window.releaseInquiry();
          return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        });
        assert(await current.isVisible());
        assert.equal(await schedule.count(),0);
        await checkCalls(true);
      }
      assert.deepEqual(errors,[]);
      await page.close();
      console.log(width,"Decisions only pass");
      continue;
    }
    await field.fill("未送信");
    assert.deepEqual(await page.evaluate(() => window.logs), []);
    assert.equal(await page.locator(".as-modes").count(),0);
    assert.equal(await button("AIで候補を補う").count(),0);
    await field.fill("失敗");
    const [failure] = await steps(1);
    assert.equal(failure.kind,"error");
    assert.equal(failure.operation,"assist.layout");
    await button("再試行").waitFor();
    await field.fill("取消");
    await page.waitForFunction(()=>window.layouts.at(-1)?.text==="取消");
    await field.fill("");
    const canceled = (await steps(2))[1];
    assert.equal(canceled.kind,"cancel");
    assert.equal(canceled.operation,"assist.layout");
    assert.notEqual(canceled.routes[0],failure.routes[0]);
    await page.locator(".as-panel").screenshot({path:".artifacts/assist/log-"+width+".png"});
    await field.fill("マルート前だけ");
    await field.press("Enter");
    const manual = (await steps(3))[2];
    assert.deepEqual(manual.after.places, ["09"]);
    assert.equal(manual.question, "マルート前だけ");
    assert(manual.routes.includes("source:local"));
    assert(manual.answer.includes(await page.locator(".as-result strong").innerText()));
    assert(!manual.routes?.some((r) => r.startsWith("request:")));
    await button("直前に印").click();
    assert.deepEqual((await steps(4))[3], { kind: "mark", target: 3 });
    await button("記録を終了").click();
    await page.waitForFunction(() => window.logs.at(-1)?.action === "stop");
    await start("?assist=0");
    await field.fill("帰宅する時間に通る人、駅の北側で");
    await page.getByText("何時ごろですか？", {exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(() => window.logs), []);
    await page.evaluate(() => sessionStorage.clear());
    await start("?pin");
    await button("ピンを選択").click();
    const [pin] = await steps(1);
    assert.equal(pin.kind, "manual");
    assert.deepEqual(pin.after.places, ["09"]);
    await start("");
    await field.fill("マルート前");
    await page.getByLabel("結果の時間帯").waitFor();
    assert.deepEqual(await page.evaluate(()=>window.layouts),[]);
    await field.fill("いちばんにぎわうのは");
    await page.locator(".as-result").getByText(/最多の時間帯/).waitFor();
    await field.fill("30代");
    await page.waitForFunction(()=>document.querySelector('[aria-label="結果の属性"]')?.value==="3");
    assert.equal(await page.evaluate(()=>window.layouts.length),1);
    await field.fill("帰宅する時間に通る人、駅の北側で");
    await page.waitForFunction(()=>window.layouts.length===2);
    await page.getByText("何時ごろですか？", { exact: true }).waitFor();
    await page.waitForFunction(() => window.logs.some(r => r.payload?.answer === "何時ごろですか？"));
    await page.waitForFunction(() => window.logs.some(r => r.payload?.operation === "assist.display"));
    const records = await steps(6);
    const layouts = records.filter(row => row.operation === "assist.layout");
    assert.equal(layouts.length, 2);
    assert.equal(layouts[0].provider, "Decisions");
    assert.equal(layouts[0].question, "いちばんにぎわうのは");
    assert(layouts[0].routes.includes("generation:none"));
    assert.equal(layouts[1].provider, "Decisions+Responses");
    assert.equal(layouts[1].question, "帰宅する時間に通る人、駅の北側で");
    assert.equal(layouts[1].answer, "何時ごろですか？");
    for (const item of ["answerability:clarify", "generation:plan", "operation:clarify", "view:table"])
      assert(layouts[1].routes.includes(item));
    const [,peak,local] = records.filter(row => row.operation === "assist");
    assert(peak.routes.includes(layouts[0].routes[0]));
    assert.equal(peak.after.metric,"peak");
    assert.equal(local.question,"30代");
    assert.equal(local.after.age,3);
    assert(local.routes.includes("source:local"));
    assert.match(local.answer,/件/);
    const clarification = records.at(-1);
    assert.equal(clarification.operation,"assist.display");
    assert.equal(clarification.answer,"何時ごろですか？");
    assert(clarification.routes.includes(layouts[1].routes[0]));
    await button("直前に印").click();
    assert.deepEqual((await steps(records.length + 1)).at(-1), { kind:"mark", target:records.length });
    await start("");
    await field.fill("マルート前とマリエ富山を比較");
    await page.locator(".as-result .as-meter").nth(1).waitFor();
    await button("前日と比較").click();
    await page.locator(".as-daily").waitFor();
    const daily = (await steps(2))[1];
    assert.equal(daily.comparisonDates.length,2);
    assert.match(daily.answer,/増減/);
    await button("この日だけ表示").click();
    await steps(3);
    const question = "この2か所の差が一番小さかったのは何時台？";
    await field.fill(question);
    const insight = page.locator(".as-insight");
    await insight.waitFor();
    const [layout,display] = (await steps(5)).slice(3);
    assert.equal(display.operation,"assist.display");
    assert.equal(display.question,question);
    assert.equal(display.routes[0],layout.routes[0]);
    assert(display.routes.includes("operation:min_gap"));
    assert(display.routes.includes("places:09.11"));
    assert.deepEqual(display.comparisonDates,[display.before.date]);
    assert.deepEqual(display.before,display.after);
    assert(display.answer.includes(await insight.locator("strong").innerText()));
    await insight.locator("summary").click();
    assert(display.answer.includes(await insight.locator("li b").first().innerText()));
    await button("表").click();
    await insight.locator("table").waitFor();
    assert.equal((await steps(5)).length,5);
    await page.locator(".as-panel").screenshot({path:".artifacts/assist/display-"+width+".png"});
    await field.fill("上限テスト 帰宅する時間に通る人、駅の北側で");
    const errorMessage = page.getByText(/追加分析の上限に達しました/);
    await errorMessage.waitFor();
    const failed = (await steps(7)).slice(5);
    assert.equal(failed[1].answer,await errorMessage.innerText());
    assert(failed[1].routes.includes("status:error"));
    assert(!JSON.stringify(failed).includes("上限テスト"));
    await field.fill("この２つって何時ごろに一番差が開くの？");
    await insight.locator("strong").waitFor();
    await steps(9);
    assert.deepEqual(await page.evaluate(()=>window.layouts.at(-1).context.selection.places),["マルート前","マリエ富山"]);
    await field.fill("逆に一番近いのは？");
    const reverse = (await steps(11)).at(-1);
    assert(reverse.routes.includes("operation:min_gap") && !reverse.routes.includes("status:error"));
    assert.deepEqual(reverse.before,reverse.after);
    const sent = await page.evaluate(()=>window.layouts.at(-1).context);
    assert.equal(sent.previous.operation,"max_gap");
    assert.equal(sent.followUp,"reverse");
    assert.equal(await insight.locator("details").getAttribute("open"),null);
    await page.locator(".as-panel").screenshot({path:".artifacts/assist/follow-"+width+".png"});
    await start("?guest");
    assert.equal(await button("AI選択 C をオン").count(),0);
    assert.equal(await button("AI選択 B をオン").count(),0);
    await field.fill("マルート前");
    assert.equal(await button("AIで候補を補う").count(), 0);
    assert.equal(await button("記録を終了").count(), 0);
    await field.press("Enter");
    await page.getByLabel("結果の時間帯").waitFor();
    assert.deepEqual(await page.evaluate(() => window.logs), []);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(width, "pass");
  }
} finally {
  await browser.close();
}
