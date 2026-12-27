import assert from "node:assert/strict";
import { build } from "esbuild";
import { resolve } from "node:path";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "../loop/node_modules/playwright/index.mjs";
import { testLogRequest } from "../../dist/conversation/test-log.js";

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
    await field.fill("未送信");
    assert.deepEqual(await page.evaluate(() => window.logs), []);
    await field.fill("駅の北側 private@example.org");
    await button("AIで候補を補う").click();
    const [suggestion] = await steps(1);
    assert.equal(suggestion.operation, "assist.suggest");
    assert.equal(suggestion.kind, "submit");
    assert.match(suggestion.question, /非表示/);
    assert(Number.isInteger(suggestion.elapsedMs));
    const [id, ...choices] = suggestion.routes;
    assert.match(id, /^request:/);
    assert.deepEqual(choices, ["card:single", "first:04", "second:none"]);
    await page
      .locator(".as-ai")
      .getByRole("button", { name: "北口・中央" })
      .click();
    const [, applied] = await steps(2);
    assert.equal(applied.operation, "assist");
    assert(applied.routes.includes(id));
    assert.deepEqual(applied.after.places, ["04"]);
    await field.fill("失敗");
    await button("AIで候補を補う").click();
    const failure = (await steps(3))[2];
    assert.equal(failure.kind, "error");
    assert.equal(failure.operation, "assist.suggest");
    assert(Number.isInteger(failure.elapsedMs));
    await field.fill("取消");
    await button("AIで候補を補う").click();
    await button("中止").click();
    const canceled = (await steps(4))[3];
    assert.equal(canceled.kind, "cancel");
    assert.equal(canceled.operation, "assist.suggest");
    assert.notEqual(canceled.routes[0], failure.routes[0]);
    await field.fill("駅の北側");
    await button("AIで候補を補う").click();
    await steps(5);
    await page.getByText(/保存済み.*5件/).waitFor();
    await page
      .locator(".as-panel")
      .screenshot({ path: ".artifacts/assist/log-" + width + ".png" });
    await field.fill("マルート前だけ");
    await field.press("Enter");
    const manual = (await steps(6))[5];
    assert.deepEqual(manual.after.places, ["09"]);
    assert.equal(manual.question, "マルート前だけ");
    assert(manual.routes.includes("source:local"));
    assert(manual.answer.includes(await page.locator(".as-result strong").innerText()));
    assert(!manual.routes?.some((r) => r.startsWith("request:")));
    await button("直前に印").click();
    assert.deepEqual((await steps(7))[6], { kind: "mark", target: 6 });
    await button("記録を終了").click();
    await page.waitForFunction(() => window.logs.at(-1)?.action === "stop");
    await start("?assist=0");
    await field.fill("駅の北側");
    await button("AIで候補を補う").click();
    await page.locator(".as-ai .as-options").waitFor();
    assert.deepEqual(await page.evaluate(() => window.logs), []);
    await page.evaluate(() => sessionStorage.clear());
    await start("?pin");
    await button("ピンを選択").click();
    const [pin] = await steps(1);
    assert.equal(pin.kind, "manual");
    assert.deepEqual(pin.after.places, ["09"]);
    await start("");
    await button("AI選択 B をオン").click();
    await field.fill("マルート前で波が大きいのは");
    await page.locator(".as-result").getByText(/最多の時間帯/).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.layouts),[{
      assistB:true,phase:"submit",text:"マルート前で波が大きいのは",current:"none",multiple:false,
    }]);
    await button("AI選択 B をオフ").click();
    await button("AI選択 C をオン").click();
    await field.fill("30代");
    await page.waitForFunction(()=>document.querySelector('[aria-label="結果の属性"]')?.value==="3");
    assert.equal(await page.evaluate(()=>window.layouts.length),1);
    await field.fill("帰宅する時間に通る人、駅の北側で");
    await page.waitForFunction(()=>window.layouts.length===2);
    await page.getByText("何時ごろですか？", { exact: true }).waitFor();
    await page.waitForFunction(() => window.logs.some(r => r.payload?.answer === "何時ごろですか？"));
    await page.waitForFunction(() => window.logs.some(r => r.payload?.operation === "assist.display"));
    const records = await steps(5);
    const layouts = records.filter(row => row.operation === "assist.layout");
    assert.equal(layouts.length, 2);
    assert.equal(layouts[0].provider, "Decisions");
    assert.equal(layouts[0].question, "マルート前で波が大きいのは");
    assert(layouts[0].routes.includes("generation:none"));
    assert.equal(layouts[1].provider, "Decisions+Responses");
    assert.equal(layouts[1].question, "帰宅する時間に通る人、駅の北側で");
    assert.equal(layouts[1].answer, "何時ごろですか？");
    for (const item of ["answerability:clarify", "generation:plan", "operation:clarify", "view:table"])
      assert(layouts[1].routes.includes(item));
    const [peak,local] = records.filter(row => row.operation === "assist");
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
    await button("AI選択 C をオフ").click();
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
    await button("AI選択 C をオン").click();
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
