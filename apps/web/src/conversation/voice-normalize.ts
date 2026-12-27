// Closed speech-only lexicon, based on canonical readings, earlier pilot and dev utterances.
// Map only place-shaped sequences. Do not infer a place from a generic suffix alone.
const rules: [RegExp, string][] = [
  [/しんすいひろば|浸水広場|新水広場|親水ひろば/g, "親水広場"],
  [/駅(?:構内|こうない|このない)(?:の)?南/g, "駅構内・南"],
  [/地下道南戸地|ちかどうみなみぐち/g, "地下道南口"],
  [/(?:まる|マル|丸)(?:ー|う|ウ)(?:っ|ッ)?[とト](?:前|まえ|マエ)/g, "マルート前"],
  [/シックビル/g, "CICビル"],
  [/(?:タピオ|パティオ)(?:さくら|サクラ|桜)/g, "パティオさくら"],
  [/(?:エヌピーシー|NPC)(?:駐車場|中社長)/gi, "NPC駐車場"],
  [/(?:ユー|ユウ)タウン(?=の|は|って|で|と|$)/g, "ユウタウン"],
  [/(?:総曲輪|そう[、 ]?がわ|ソーガワ|総川|そうガバ|そう、ガバ)(?:フェリオ|フィリオ)/g, "総曲輪フェリオ"],
  [/(?:総曲輪|そう[、 ]?がわ|ソーガワ|総川)(?:ベース|ベイス)/g, "SOGAWA BASE"],
  [/エルサ(?:界|カエ|かえ|栄)/g, "エルサカエ"],
  [/中央(?:どおり|通り)/g, "中央通り"],
  [/国陸銀行|ほくりくぎんこう/g, "北陸銀行"],
  [/(?:旧|きゅう|キュー|Q)?(?:ピーオー|P[.]?O[.]?)(?:ボックス|BOX)/gi, "旧P.O.BOX"],
  [/(?:松井|マツイ)(?:電機|電気|電器)/g, "マツイ電器"],
  [/(?:旧|キュー)メンズ(?:トゥモロー|トゥモロウ)/g, "旧メンズトゥモロー"],
  [/戦国町通り|せんごくまちどおり/g, "千石町通り"],
  [/ミニこうぼう/g, "ミニ工房"],
];

export function normalizeSpeech(s: string) {
  return rules.reduce((value, [pattern, name]) => value.replace(pattern, name), s.normalize("NFKC"));
}
