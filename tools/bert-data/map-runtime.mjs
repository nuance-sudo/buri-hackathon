import {build} from "esbuild";
import {createRequire} from "node:module";
import {mkdirSync} from "node:fs";
import {resolve} from "node:path";

// Same browser boundary as tools/conversation-eval/run.mjs, no network.
export async function runtime(dir) {
  mkdirSync(dir,{recursive:true});
  const outfile = resolve(dir,"map.cjs");
  await build({
    stdin:{resolveDir:process.cwd(),contents:`
      export { createConversation } from "./apps/web/src/conversation/conversation.js";
      export { resolveTurn, assertPlan } from "./apps/web/src/conversation/decision.ts";
      export { applyAutomatic } from "./apps/web/src/conversation/automatic.ts";
      export { aliases } from "./apps/web/src/conversation/place-aliases.ts";
      export { TOKEN } from "./src/conversation/calendar.ts";
      export { localConditionReply } from "./src/conversation/condition-decision.ts";
      export { turn } from "./src/conversation/contract.ts";
      export { calibration } from "./tools/conversation-eval/calibration.ts";
      export function setTransport(handler) { transport = handler; }
    `}, bundle:true, platform:"node", format:"cjs", outfile,
    define:{"import.meta.env":"{}"},
    banner:{js:"let transport; const fetch = (...args) => transport(...args);"},
  });
  return createRequire(import.meta.url)(outfile);
}
