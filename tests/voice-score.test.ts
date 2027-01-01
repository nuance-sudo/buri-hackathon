import { expect, it } from "vitest";
import { cameraNames } from "../src/conversation/assist.js";
import { score } from "../tools/loop/voice-score.js";

it("音声補正前後で2地点の順序と日時・属性を比較する", () => {
  const phrase = "昨日13時の親水広場とマルート前の20代";
  const result = score(phrase, phrase.replace("親水", "浸水"));
  expect(result.expected.places).toEqual([["01"], ["09"]]);
  expect(result.raw.errors).toBe(1);
  expect(result.raw.placesMatch).toBe(false);
  expect(result.corrected.errors).toBe(0);
  expect(result.corrected.conditionsMatch).toBe(true);
  for (const missing of ["昨日", "13時", "20代"]) {
    expect(score(phrase, phrase.replace(missing, "")).corrected.conditionsMatch).toBe(false);
  }
  expect(score(phrase, "昨日13時のマルート前と親水広場の20代").raw.placesMatch).toBe(false);
});

it("無音と曖昧な地域に特定地点を誤挿入した場合を区別する", () => {
  expect(score("", "浸水広場").corrected.extraPlaces).toEqual(["01"]);
  expect(score("総曲輪", "総曲輪フェリオ").raw.placesMatch).toBe(false);
  expect(cameraNames).toHaveLength(27);
  for (const name of cameraNames) expect(score(name, name).expected.places.length).toBeGreaterThan(0);
});
