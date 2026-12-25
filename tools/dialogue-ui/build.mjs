// Run from repository root. Only this self-contained preview uses scripted choices.
import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const result = await build({
  entryPoints: ["tools/dialogue-ui/guide.js"], bundle: true, write: false,
  outdir: ".artifacts/dialogue-ui", nodePaths: [resolve("apps/web/node_modules")],
  platform: "browser", format: "iife", minify: true, jsx: "automatic", legalComments: "inline",
  define: { "process.env.NODE_ENV": '"production"', "import.meta.env": JSON.stringify({
    VITE_PUBLIC_SITE: "true", VITE_DIALOGUE_TRIAL: "b5",
    VITE_CONVERSATION_ORIGIN: "https://example.fn.lambda-web.ap-northeast-1.on.aws",
  }) },
});
const get = ext => result.outputFiles.find(file => file.path.endsWith(ext)).text;
const template = await readFile("tools/dialogue-ui/demo.html", "utf8");
const licenses = await Promise.all(["react", "react-dom", "scheduler", "zod"].map(async pkg => {
  const base = pkg === "zod" ? "" : "apps/web/";
  return pkg + "\n" + await readFile(base + "node_modules/" + pkg + "/LICENSE", "utf8");
}));
const html = template.replace("/* CSS */", () => get(".css"))
  .replace("/* SCRIPT */", () => get(".js").replace(/<\/script/gi, "<\\/script")) +
  "\n<!--\n" + licenses.join("\n") + "\n-->\n";
await mkdir("walkthrough", { recursive: true });
await writeFile("walkthrough/kanburi-b45.html", html);
