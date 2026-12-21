// Dedicated synthetic run. The ordinary preview, CI and local harness never load credentials.
import { chromium, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { startLocalServer } from "../../dist/api/local-server.js";
import { loadConversation } from "./conversation-fixture.mjs";

const live = process.argv.includes("--live");
// Resume the final two questions without paying to repeat the successful prefix.
const recovery = live && process.argv.includes("--resume-chart");
const replayPrefix = recovery || (live && process.argv.includes("--resume-share"));
const output = ".artifacts/conversation/" + (live ? "live" : "fixed");
const cases = [
  ["中央通りの13時を前週と比較", "20件多かった"],
  ["何％増えた？", "20％増", "rate"],
  ["試食を通過数の5％分用意するなら？", "目安は6個", "share"],
  ["14時のグラフを見せて", "14時台"],
];
let decisions = 0, agents = 0, step = 0;
async function providers() {
  const { liveModels, limitCalls } = await import("../../dist/conversation/models.js");
  const remote = await liveModels(process.env.CONVERSATION_PROFILE, process.env.OPENAI_SECRET_ARN ?? "",
    process.env.CONVERSATION_MODEL ?? "amazon.nova-lite-v1:0");
  const api = recovery ? limitCalls(remote, 2, 0) : replayPrefix ? limitCalls(remote, 4, 1) : remote;
  return {
    async decide(t, signal) {
      // The replayed prefix is synthetic and must satisfy the v2 decision contract.
      const index = cases.findIndex(([question]) => question === t.text);
      if (index < 0) throw new Error("Non-fixture prompt");
      if (replayPrefix && (index < 2 || (recovery && index === 2))) {
        return {
          purpose: { choice: ["compare.difference", "compare.rate", "derive.proportion"][index], confidence: 1 },
          time: { choice: index === 0 ? "hour" : "inherit", confidence: 1 },
          aggregation: { choice: "unspecified", confidence: 1 },
        };
      }
      decisions++;
      try {
        const result = await api.decide(t, signal);
        console.log({ decisions, phase: t.phase, result });
        return result;
      } catch (error) {
        console.error("Decision failed", /^Decision HTTP [1-5][0-9]{2}$/.test(error.message) ? error.message : error.name);
        throw error;
      }
    },
    async analyze(t, signal) {
      if (replayPrefix && t.text === cases[1][0]) return { name: "comparePlaces", operation: "rate" };
      if (recovery) throw new Error("Replay unavailable tool");
      agents++;
      try {
        const tool = await api.analyze(t, signal);
        console.log({ agents, tool });
        return tool;
      } catch (error) {
        console.error("Tool selection failed", error.name, error.$metadata?.httpStatusCode);
        throw error;
      }
    },
  };
}

async function run() {
  await mkdir(output, { recursive: true });
  const conversation = live ? await providers() : undefined;
  const { server, origin } = await startLocalServer({
    sourceMode: "local-duckdb",
    provider: { getRepository() { throw new Error("Only the synthetic fixture may supply readings"); } },
  }, { webRoot: "apps/web/dist", conversation });
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
      args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    const page = await browser.newPage({ viewport: { width: 1360, height: 850 }, serviceWorkers: "block", timezoneId: "Asia/Tokyo" });
    page.setDefaultTimeout(60000);
    await loadConversation(page, origin);
    await page.getByRole("button", { name: "まちの動き" }).click();
    const field = page.getByRole("textbox", { name: "メッセージ" });
    await field.waitFor({ state: "visible", timeout: 60000 });
    const response = phase => page.waitForResponse(res => res.url() === origin + "/conversation" &&
      res.request().postDataJSON().phase === phase);
    for (const [i, [question, answer, operation]] of cases.entries()) {
      step = i + 1;
      const [preview] = await Promise.all([response("preview"), field.fill(question)]);
      const hint = await preview.json();
      expect(hint.provider).toBe(live ? "decisions" : "fixed");
      expect(hint.agent).toBeUndefined();
      const [submit] = await Promise.all([response("submit"), field.press("Enter")]);
      if (recovery && i === 2) {
        expect(submit.status()).toBe(503);
        await expect(page.locator(".msg-alert")).toBeVisible({ timeout: 20000 });
        await expect(page.locator(".simple-time input")).toHaveValue("13");
        console.log({ step: i + 1, replayedFailure: true, hour: 13 });
        continue;
      }
      expect(submit.status()).toBe(200);
      const result = await submit.json();
      console.log(replayPrefix && i < 2 ? { step: i + 1, replayed: true } : { step: i + 1, preview: hint.choice, ...result });
      expect(result.provider).toBe(hint.provider);
      expect(result.tool?.operation).toBe(operation);
      await expect(page.locator(".msg-answer").last()).toContainText(answer, { timeout: 20000 });
      if (operation === "share") {
        await page.locator(".msg-answer").last().locator("summary").click();
        await page.screenshot({ path: output + "/estimate.png" });
      }
    }
    await expect(page.locator('.msg-widget[data-kind="chart"]')).toBeVisible();
    await page.screenshot({ path: output + "/chart.png" });
  } finally {
    await browser?.close();
    server.close();
  }
}
try {
  await run();
} catch (error) {
  // Never print SDK payloads, request data, environment or credentials.
  console.error("Conversation smoke failed", { step, name: error.name, check: error.matcherResult?.name });
  process.exitCode = 1;
} finally {
  console.log({ live, replayPrefix, recovery, decisions, agents });
}
