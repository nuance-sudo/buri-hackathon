import { parseArgs } from "node:util";
import { exportDeliverySnapshot } from "./delivery-snapshot.js";
import { extensionArgs } from "./local-extensions.js";
import { POINTER_KEY } from "./delivery-repository.js";

try {
  const { values } = parseArgs({ options: {
    ...extensionArgs,
    source: { type: "string" }, output: { type: "string" }, version: { type: "string" },
    "published-at-jst": { type: "string" }, format: { type: "string", default: "auto" },
  } });
  const { source, output, version, "published-at-jst": publishedAtJst, format } = values;
  if (!source || !output || !version || !publishedAtJst || (format !== "auto" && format !== "duckdb" && format !== "fabric")) {
    throw new Error("Usage: npm run snapshot:export -- --source DIR --output DIR --version VERSION " +
      "--published-at-jst TIMESTAMP [--format auto|duckdb|fabric]");
  }
  await exportDeliverySnapshot(source, output, { version, publishedAtJst, format, extensions: values });
  console.log(`Exported delivery snapshot ${version} to ${output}; pointer: ${POINTER_KEY}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
