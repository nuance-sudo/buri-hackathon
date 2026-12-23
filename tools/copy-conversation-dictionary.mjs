// esbuild bundles the tokenizer but its Node loader reads the gzipped IPADIC files at runtime.
import { copyFile, cp, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const root = name => dirname(require.resolve(name + "/package.json"));
const output = "dist/conversation-web";
await cp(join(root("kuromoji"), "dict"), join(output, "dict"), { recursive: true });
for (const [name, licenses] of Object.entries({
  kuromoji: ["LICENSE-2.0.txt", "NOTICE.md"],
  doublearray: ["LICENSE.txt"], async: ["LICENSE"], lodash: ["LICENSE"], zlibjs: ["LICENSE"],
})) {
  const target = join(output, "licenses", name);
  await mkdir(target, { recursive: true });
  for (const file of licenses) await copyFile(join(root(name), file), join(target, file));
}
