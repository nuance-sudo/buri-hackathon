import { expect,it } from "vitest";
import { collect } from "../src/events/intake.js";
const run = "20261230-manual";
import { dayAreas,eventMonths,onDate } from "../apps/web/src/conversation/map-events.js";

const festival = { name:"広場の催し",venue:"グランドプラザ",date:"2026-12-30",end_date:"2027-02-02",
  event_status:"scheduled",source_url:"https://example.org" };
const schedule=collect([{run_id:run,discovered_by:"grok-web",status:"success",items:[
  festival,{...festival,name:"別の催し",date:"2027-01-02",end_date:undefined},
  {...festival,name:"駅前の催し",date:"2027-01-02",end_date:undefined,venue:"富山駅",
    venues:[{name:"富山駅北口広場"},{name:"富山駅南口広場"}]},
]}]).rows;
it("keeps every covered month selectable and includes both endpoints",()=>{
  expect(eventMonths(schedule)).toEqual(["2026-12-01","2027-01-01","2027-02-01"]);
  for(const day of ["2026-12-30","2026-12-31","2027-01-01","2027-02-02"])
    expect(dayAreas(schedule,day)).toHaveLength(1);
  for(const day of ["2026-12-29","2027-02-03"]) expect(dayAreas(schedule,day)).toEqual([]);
});
it("groups co-located events, preserving both station squares on the same day",()=>{
  const areas=dayAreas(schedule,"2027-01-02");
  expect(onDate(schedule,"2027-01-02")).toHaveLength(3);
  expect(areas).toHaveLength(3);
  expect(areas[0].event.name).toBe("広場の催し ／ 別の催し");
  expect(areas.slice(1).map(a=>a.event.label)).toEqual(["富山駅北口広場","富山駅南口広場"]);
});
it("retains existing calendars and clears the Sanno envelope after June 2",()=>{
  expect(dayAreas([],"2026-06-02")[0].event.label).toBe("山王祭");
  expect(dayAreas([],"2026-06-03")).toHaveLength(0);
});
it("shows the full event period and separates details for events at the same venue",()=>{
  const [plaza,north,south]=dayAreas(schedule,"2027-01-02");
  expect(plaza.summaries).toHaveLength(2);
  expect(plaza.summaries[0]).toMatchObject({name:"広場の催し",start:"2026-12-30",end:"2027-02-02",sources:["https://example.org"]});
  expect(north.summaries[0].venue).toBe("富山駅北口広場");
  expect(south.summaries[0].venue).toBe("富山駅南口広場");
  expect(dayAreas([],"2026-06-01")[0].summaries[0].venue).toContain("日枝神社");
});
