import { straightLineRing } from "../../../src/events/ring.ts";

const iso = day => "2026-" + day.slice(0, 2) + "-" + day.slice(2);
export const short = date => date.slice(5).replace("-", "");

export function setup(data, map) {
  const days = "0524 0525 0526 0531 0601 0602 0606 0613 0919 0920 0926 0927".split(" ");
  for (const [name, venue, dates] of [
    ["山王まつり", "日枝神社", days.slice(3, 6)],
    ["富山まつり", "城址公園", days.slice(-2)],
  ]) {
    for (const day of dates) {
      map.rows.push({ ...map.rows[0], labels: [venue], item: { name, venue, date: iso(day) } });
    }
  }
  data.sites.forEach((site, i) => {
    site.longitude = 137.214 + i / 10000;
    site.latitude = 36.689;
  });
  data.calendar.today = data.calendar.latest = iso(days.at(-1));
  data.calendar.predicted.clear();
  data.days.clear();
  days.forEach((day, index) => {
    data.days.set(iso(day), {
      hasAttributes: true,
      observe({ locationId: id }, hour, age) {
        if (day === "0613" && id === "20" && hour === 14) return null;
        if (day === "0613" && id === "20" && hour === 15) return 0;
        // M10 must detect a reversed subtraction, including a negative difference.
        let count = (day === "0606" ? 100 : 10 + 7 * index) + 3 * Number(id) + hour;
        if (day === "0613" && ["17", "09"].includes(id) && hour >= 16 && hour <= 18) {
          count = hour + 103;
        }
        if (day === "0531" && id === "20" && hour === 17) count = 500;
        return age === 2 ? Math.floor(count / 4) : count;
      },
    });
  });

  // Only S08 lacks the comparison date. Restore it before the next conversation.
  const previousWeek = data.days.get(iso("0606"));
  window.configure = missing => {
    if (missing) data.days.delete(iso("0606"));
    else data.days.set(iso("0606"), previousWeek);
    data.calendar.observed = new Set(data.days.keys());
  };
}

export function setupDialogue(data, testMap) {
  const day29="2026-12-29";
  testMap.dialogue={current:undefined};
  testMap.nearbyRequest={current:false};
  testMap.show=(date,focus)=>{window.focused={date,venue:focus.venue};};
  data.calendar.today="2026-12-30";
  data.calendar.latest=day29;
  data.days.clear();
  for (const n of ["01","08","15","22","29","30"]) {
    data.days.set("2026-12-"+n,{hasAttributes:true,observe(s,h){
      return n==="29" ? (h===16?300:50) : 100;
    }});
  }
  data.calendar.observed=new Set(data.days.keys());
  data.sites.forEach((s,i)=>Object.assign(s,{longitude:i===16?137.214615:137.217+i/10000,latitude:36.689072}));
  testMap.rows=[["駅の催し","富山駅",137.213,36.701],["エコリンク","グランドプラザ",137.214615,36.689072]]
  .map(([name,venue,x,y])=>({item:{name,venue,date:"2026-12-20",end_date:"2027-01-10",
    start_at:"2026-12-20T10:00:00+09:00",end_at:"2027-01-10T20:00:00+09:00"},
    labels:[venue],sources:new Set(),rings:[straightLineRing([x,y],80)]}));
  window.reopen=()=>{testMap.nearbyRequest.current=true; window.start();};
  window.delay=ms=>{data.ensureMeasurements=()=>new Promise(r=>setTimeout(r,ms));};
}

export function setupVenues(data,map) {
  const day="2026-12-29";
  const locations=[["富山駅北口広場",137.2138,36.70261],["富山駅南口広場",137.2129,36.70085]];
  map.rows=locations.map(([venue,x,y],i)=>{
    Object.assign(data.sites[i===0?3:9],{latitude:y,longitude:x});
    return {eventId:"light",occurrenceId:"light-"+i,keywords:["光の祭典"],
      item:{name:"富山駅イルミネーション",venue,date:day},
      labels:[venue],sources:new Set(),rings:[straightLineRing([x,y],90)]};
  });
  map.show=(date,focus)=>{window.focused=[focus,...focus.additional??[]].map(f=>f.venue);};
}
