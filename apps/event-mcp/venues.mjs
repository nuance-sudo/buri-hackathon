// Reuse only unambiguous named locations, never the representative point of a multi-venue festival.
import {readFileSync, writeFileSync, mkdirSync} from "node:fs";
const html = readFileSync("../../docs/map-prototype.html","utf8");
const events = JSON.parse(html.match(/id="calendar-events"[^>]*>([\s\S]*?)<\/script>/)[1]);
const names = ["富山駅南北自由通路","グランドプラザ","富山市民プラザ","富山城址公園","富岩運河環水公園"];
const points = names.map(name=>{
  const matches = events.map(e=>e.venue).filter(v=>v.name===name);
  const first = matches[0];
  if (!first || !matches.every(v=>v.latitude===first.latitude && v.longitude===first.longitude &&
      v.coordinatePrecision===first.coordinatePrecision && v.sourceUrl)) throw Error("Check reference: "+name);
  return first;
});
mkdirSync("generated",{recursive:true});
writeFileSync("generated/points.json",JSON.stringify(points));
