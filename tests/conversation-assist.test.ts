/// <reference types="vite/client" />
import { expect, it, vi } from "vitest";
import { suggest } from "../src/conversation/assist.js";
import { interpretDraft } from "../apps/web/src/conversation/assist-draft.js";
import { initialSelection } from "../apps/web/src/conversation/selection-state.js";
import type { DemoData } from "../apps/web/src/conversation/snapshot.js";
// @ts-expect-error Synthetic fixture.
import { fixture } from "../tools/conversation-eval/replay.mjs";

const data: DemoData = fixture();
const plan = initialSelection(data.sites,data.calendar.latest);
const draft = (text:string) => interpretDraft(text,plan,data.sites,data.calendar);
const ids = (text:string) => draft(text).groups.map(group => group.map(s => s.locationId));

it("keeps broad place names open without borrowing either default pin", () => {
  expect(ids("マルート前と駅の北側を比較したい")).toEqual([["09"],["04","03","05"]]);
  expect(ids("富山駅北口・中央とマルート前")).toEqual([["04"],["09"]]);
  expect(ids("駅前の北口の人通り")).toEqual([["04","03","05"]]);
  expect(ids("まるーとと")).toEqual([["09"]]);
  expect(draft("マルート前と").card).toBe("compare");
  expect(ids("知らない場所")).toEqual([]);
  expect(draft("マルート前とマリエとフェリオ").issue).toBeTruthy();
});
it("keeps a pending comparison only while a second place is being entered", () => {
  for (const input of ["マルート前と", "マルート前と北", "マルート前と北口", "北口・東と、"]) {
    expect(draft(input).card).toBe("compare");
  }
  expect(draft("マルート前").card).toBe("single");
  expect(draft("まるーと").card).toBe("single");
  expect(draft("マルート前の人通りをもっと詳しく").card).toBe("single");
});
it("offers controls for ambiguity and leaves out unsupported filters", () => {
  expect(draft("若い人が多い場所")).toMatchObject({card:"rank", askAge:true});
  expect(draft("総曲輪の若い人の人通り")).toMatchObject({askAge:true,plan:{age:null}});
  expect(draft("20代から30代の女性")).toMatchObject({askAge:true,plan:{age:null}});
  expect(draft("午後にピークは？")).toMatchObject({askTime:true,card:"peak"});
  expect(draft("ハロウィンの富山駅前").issue).toBeTruthy();
  expect(draft("富山駅の乗車人数").issue).toBeTruthy();
  expect(draft("６月６日 ３０代の１３時").plan).toMatchObject({date:"2026-06-06",age:3,hour:13});
  expect(draft("12時から15時までの合計").plan).toMatchObject({from:12,to:14,metric:"sum"});
  expect(draft("マルート前を予測").plan.forecast).toBe(true);
});
it("requests only a card and two optional cameras with no history", async () => {
  const body = { assist:true,phase:"submit",text:"駅の向こうと比べたい" };
  const decide = vi.fn(async () => ({card:{choice:"compare"},first:{choice:"04"},second:{choice:"none"}}));
  await expect(suggest({...body,history:[]},decide)).rejects.toThrow();
  await expect(suggest({...body,phase:"preview"},decide)).rejects.toThrow();
  expect(decide).not.toHaveBeenCalled();
  expect(await suggest(body,decide)).toEqual({card:"compare",first:"04",second:"none"});
  expect(decide).toHaveBeenCalledWith({text:body.text},expect.any(Array));
  await expect(suggest(body,async () => ({card:{choice:"single"},first:{choice:"28"},second:{choice:"none"}}))).rejects.toThrow();
});
