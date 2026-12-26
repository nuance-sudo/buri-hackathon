import { build } from "esbuild";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const read = path => readFileSync(path,"utf8");
const logo = "data:image/png;base64," + readFileSync("apps/web/public/assets/kanburi-header.png").toString("base64");
const ml = "apps/web/node_modules/maplibre-gl/";
const bundle = await build({
  entryPoints:["tools/assist/demo.jsx"],bundle:true,write:false,outdir:"walkthrough",minify:true,
  jsx:"automatic",nodePaths:["apps/web/node_modules"],format:"iife",target:"es2022",
  define:{"import.meta.env":"{}",__CITY_ASSET__:'""',"process.env.NODE_ENV":'"production"'},
  plugins:[{ name:"embedded", setup(b) {
    b.onResolve({filter:/\.css\?inline$/},args=>({path:args.resolveDir+"/"+args.path.split("?")[0],namespace:"inline"}));
    b.onLoad({filter:/.*/,namespace:"inline"},args=>({contents:read(args.path),loader:"text"}));
    b.onResolve({filter:/worker\.mjs\?url$/},()=>({path:"worker",namespace:"embedded"}));
    b.onLoad({filter:/.*/,namespace:"embedded"},()=>({contents:"export default URL.createObjectURL(new Blob(["+
      JSON.stringify(read(ml+"dist/maplibre-gl-worker.mjs"))+"],{type:'text/javascript'}))"}));
    b.onLoad({filter:/Conversation(Map\.tsx|Panel\.js)$/},args=>({
      loader:"tsx",contents:read(args.path)
        .replaceAll("new URLSearchParams(location.search)",'new URLSearchParams("basemap=offline-grid")')
        .replace('const publicSite = import.meta.env.VITE_PUBLIC_SITE === "true";', 'const publicSite = true;')
        .replace("./assets/kanburi-header.png",logo).replace("富山駅 – 総曲輪・西町","操作デモ · 地点配置と数値は架空です"),
    }));
    b.onLoad({filter:/conversation\/snapshot\.ts$/},args=>({loader:"ts",
      contents:read(args.path).replace(/today: new Intl.*?,\n/,'today: "2026-06-13",\n')}));
  }}],
});
const part = ext => bundle.outputFiles.find(f=>f.path.endsWith(ext)).text;
mkdirSync("walkthrough",{recursive:true});
writeFileSync("walkthrough/kanburi-assist.html",`<!doctype html><html lang="ja"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline' blob:; worker-src blob: data:; img-src blob: data:; connect-src blob:">
<title>勘ぶり。｜地図から人通りを調べる</title><style>${part(".css")}
.map-frame .map-canvas{position:absolute;inset:0}.map-frame .basemap-menu{display:none}.simple-top .simple-kind:before{content:"合成データ · "}
</style><body><div id="root"></div><script>${part(".js").replaceAll(/<\/script/gi,"<\\/script")}</script>
<!-- ${read(ml+"LICENSE.txt").replaceAll("--","—")} --></body></html>`);
