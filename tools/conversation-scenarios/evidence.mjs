import { readFileSync, writeFileSync } from "node:fs";
import { unzipSync } from "fflate";

// On a busy CPU renderer Playwright's screenshot can time out even when
// tracing has already captured the last visible frame.
export function saveLastFrame(path) {
  const frames = unzipSync(readFileSync(path + ".zip"), {
    filter: file => file.name.startsWith("screencast/") && file.name.endsWith(".jpeg"),
  });
  const last = Object.keys(frames).sort().at(-1);
  if (last) writeFileSync(path + ".jpeg", frames[last]);
  return !!last;
}
