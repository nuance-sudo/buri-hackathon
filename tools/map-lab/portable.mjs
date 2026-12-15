// After verify.sh, bundle the built map and public survey files for local use.
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import assert from "node:assert/strict";
const root = new URL("../../", import.meta.url);
const dist = new URL("apps/map-lab/dist/", root);
const read = path => readFile(new URL(path, dist), "utf8");
const assets = await readdir(new URL("assets/", dist));
const worker = assets.find(name => name.startsWith("maplibre-gl-worker-"));
const workerData = await readFile(new URL("assets/"+worker,dist),"base64");
const js = await read("assets/"+assets.find(name => name.startsWith("index-") && name.endsWith(".js")));
const css = await read("assets/"+assets.find(name => name.endsWith(".css")));
const external = 'new URL("'+worker+'",import.meta.url).href';
assert.ok(js.includes(external), "Review worker URL after Vite upgrade");
const script = js.replace(external, `URL.createObjectURL(new Blob([Uint8Array.from(atob("${workerData}"),c=>c.charCodeAt(0))],{type:"text/javascript"}))`);
let embedded = "";
for (const dir of ["", "sogawa/", "district/", "town/", "pulse/"]) {
  for (const name of ["buildings.geojson","manifest.json","survey-template.csv"]) {
    const body = await read("data/"+dir+name);
    assert.ok(!/<\/script/i.test(body));
    embedded += `<script type="text/plain" id="asset-${dir}${name}">${body}</script>\n`;
  }
}
const license = await readFile(new URL("apps/map-lab/node_modules/maplibre-gl/LICENSE.txt",root),"utf8");
const html = (await read("index.html")).replace(/<script type="module".*?<\/script>/,"")
  .replace(/<link rel="stylesheet".*?>/,()=>`<style>${css}</style>`)
  .replace("</body>",()=>`${embedded}<script type="module">${script.replace(/<\/script/gi,"<\\/script")}</script>
  <details style="max-width:85%;margin:auto"><summary>MapLibre GL JS license</summary><pre style="white-space:pre-wrap">${license.replaceAll("&","&amp;").replaceAll("<","&lt;")}</pre></details></body>`);
await mkdir(new URL("walkthrough/",root),{recursive:true});
await writeFile(new URL("walkthrough/toyama-3d.html",root),html);
