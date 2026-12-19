// Local, read-only interpretation of a message. Previewing a route never commits map state.
import { compareStops } from "../pulse/copilot-analysis.js";
import { dates, labels, reading } from "./snapshot.js";

export function createConversation(data, pair, log) {
  const last = log.at(-1);
  const { sites, session, event, venue, days } = data;
  const attr = (a) => (a === null ? "全体" : labels[a]);
  const short = [
    "親水広場",
    "アーバンプレイス",
    "北口・西",
    "北口・中央",
    "北口・東",
    "駅構内・南",
    "南北自由通路",
    "地下道南口",
    "マルート前",
    "南口ロータリー",
    "マリエ富山",
    "CICビル",
    "パティオさくら",
    "市民プラザ",
    "NPC駐車場",
    "ユウタウン",
    "総曲輪フェリオ",
    "エルサカエ",
    "SOGAWA BASE",
    "中央通り",
    "北陸銀行",
    "旧P.O.BOX",
    "マツイ電器",
    "旧メンズトゥモロー",
    "インフェイズ",
    "千石町通り",
    "ミニ工房",
  ];
  const name = (p) => short[+p.locationId - 1] || p.displayName;
  const fmt = (n) => (n == null ? "—" : n.toLocaleString("ja-JP"));
  const day = (d) => d.slice(5).split("-").map(Number).join("/");
  const byId = (id) => sites.find((p) => p.locationId === id);
  const rangeMode = (pl) => pl.metric === "sum" || pl.metric === "mean";
  const metricName = { hour: "時刻別", sum: "合計", mean: "平均", peak: "ピーク" };
  const span = (pl) => pl.from + "〜" + pl.to + "時台";
  const timeLabel = (pl) => (rangeMode(pl) ? span(pl) + " " + metricName[pl.metric] : pl.hour + "時台");
  const units = (pl) => (pl.metric === "mean" ? "件/時" : "件");
  const ageName = (pl) => (pl.age == null ? "全年代" : "推定" + attr(pl.age));
  const delta = (a, b) => Math.round((a - b) * 10) / 10;
  const signed = (n) => (n > 0 ? "+" + fmt(n) : fmt(n));
  const hourly = (pl, p, t) => reading(data, pl, p, t);
  const read = (pl, p, t) => {
    if (t != null || !rangeMode(pl)) return hourly(pl, p, t ?? pl.hour);
    const nums = hours.slice(pl.from, pl.to + 1).map((i) => hourly(pl, p, i));
    if (!nums.length || nums.some((v) => v == null)) return null;
    const total = nums.reduce((a, b) => a + b, 0);
    return pl.metric === "mean" ? Math.round((total * 10) / nums.length) / 10 : total;
  };
  const pool = (pl) => sites.filter((p) => !pl.area || p.areaId === pl.area);
  const order = (pl) =>
    pool(pl)
      .filter((p) => read(pl, p) != null)
      .sort((a, b) => read(pl, b) - read(pl, a));
  const hours = Array.from({ length: 24 }, (_, i) => i);
  function planMap(pl) {
    if (!rangeMode(pl)) return null;
    return { label: timeLabel(pl), unit: units(pl), values: new Map(sites.map((p) => [p.locationId, read(pl, p)])) };
  }
  function compareDays(pl, p) {
    const now = read({ ...pl, date: session.dateJst }, p),
      before = read({ ...pl, date: session.baselineDateJst }, p);
    return { now, before, diff: now == null || before == null ? null : delta(now, before) };
  }
  function currentWeather(pl) {
    const rows = days.get(pl.date).weather.filter((x) => x.hourJst === pl.hour);
    return {
      temp: rows.find((x) => x.metricKey === "air_temperature_c")?.value ?? "—",
      rain: rows.find((x) => x.metricKey === "precipitation_mm")?.value ?? "—",
    };
  }
  function limitations(q) {
    if (
      /(移動人数|移動した|回遊|歩いた|行った|流れた|流入|流出|向かった|移った|移動経路|何人.*歩|歩行ルート|から.*まで.*何人)/.test(
        q,
      )
    )
      return "path";
    if (/乗車人数|降車人数|実際に乗|乗った人|乗客|乗降|乗車数|乗ったの|乗った人数/.test(q)) return "riders";
    if (/明日|あした|来週|予報|予測|今日|昨日|リアルタイム|今の混雑|明後日|あすの/.test(q)) return "future";
    if (/売上予想|何個売|何食売|購買人数|来店客数|売れる数|売上高|参加者数/.test(q)) return "sales";
    return null;
  }
  const blockedCopy = {
    path: [
      "移動人数は分かりません",
      "カメラごとの延べ通過数を収録しています。同じ人が2地点を通ったかは確認できず、差を移動人数として扱えません。",
    ],
    riders: [
      "実際の乗降人数は分かりません",
      "電停までの直線距離とダイヤ上の発車予定を調べられます。乗降実績は含まれていません。",
    ],
    future: [
      "この日付の予測はできません",
      "このモックにあるのは2026年6月6日・13日の実績です。年代別の将来予測も含まれていません。",
    ],
    sales: [
      "通過数から売上や来店人数は求められません",
      "来店や購入、参加の実績は収録されていません。周辺の人通りを調べて、お店の記録と照らし合わせてください。",
    ],
  };
  function peak(pl) {
    const valid = hours.filter((t) => t >= pl.from && t <= pl.to && pl.places.every((p) => read(pl, p, t) != null));
    const total = (t) => pl.places.reduce((n, p) => n + read(pl, p, t), 0);
    return valid.sort((a, b) => total(b) - total(a))[0];
  }
  const normalize = (s) => s.normalize("NFKC").toLowerCase().replace(/\s/g, "");
  const aliases = [
    "親水",
    "アーバン",
    "北口西",
    "北口",
    "北口東",
    "構内南",
    "自由通路|駅構内",
    "地下道",
    "マルート|富山駅|南口",
    "ロータリー横",
    "マリエ",
    "cic",
    "パティオ",
    "市民プラザ",
    "npc",
    "ユウタウン",
    "フェリオ|総曲輪|そうがわ",
    "エルサカエ",
    "sogawa|旧富山西武",
    "中央通り",
    "北陸銀行",
    "p.o.box",
    "マツイ",
    "旧メンズ",
    "インフェイズ",
    "千石町",
    "ミニ工房",
  ];
  function findPlaces(q) {
    const hits = [];
    for (const p of sites) {
      for (const word of [p.displayName, ...(aliases[Number(p.locationId) - 1] || "").split("|")]) {
        const key = normalize(word),
          start = q.indexOf(key);
        if (key && start >= 0) hits.push({ p, start, end: start + key.length });
      }
    }
    const keep = [];
    for (const match of hits.sort((a, b) => b.end - b.start - (a.end - a.start))) {
      if (!keep.some((x) => x.p === match.p || (x.start < match.end && x.end > match.start))) keep.push(match);
    }
    const list = keep.sort((a, b) => a.start - b.start).map((x) => x.p);
    if (/富山駅(北口|構内|地下道)/.test(q) && !q.includes("マルート")) return list.filter((p) => p.locationId !== "09");
    return list;
  }
  function candidates(query) {
    const q = normalize(query).replaceAll("とやま", "富山").replaceAll("そうがわ", "総曲輪"),
      match = findPlaces(q);
    const key = (q.match(/富山駅北口|北口|富山駅南口|南口|富山駅|とやまえき|富山|総曲輪|そうがわ|総曲|中央通|駅/) ||
      [])[0];
    const region =
      key &&
      (/北口/.test(key)
        ? [3, 4, 5]
        : /南口/.test(key)
          ? [9, 10, 8]
          : /総|そう/.test(key)
            ? [17, 16, 19, 18]
            : /中央/.test(key)
              ? [20]
              : [9, 4, 7, 6, 10, 3, 5, 8]);
    const partial = sites.filter(
      (p) => q && (normalize(p.displayName + name(p)).includes(q) || q.includes(normalize(name(p)))),
    );
    return [
      ...new Set([
        ...match,
        ...partial,
        ...(region || []).map((n) => byId(String(n).padStart(2, "0"))).filter(Boolean),
      ]),
    ];
  }
  function pairFor(pl, other = pair) {
    return pl.length === 2 ? pl : [pl[0], [...other, ...pair, ...sites].find((p) => p !== pl[0])];
  }
  function decide(text, base) {
    const q = normalize(text)
        .replaceAll("とやまえき", "富山駅")
        .replaceAll("とやま", "富山")
        .replaceAll("そうがわ", "総曲輪")
        .replaceAll("ひかく", "比較")
        .replaceAll("らんきんぐ", "ランキング")
        .replaceAll("てんき", "天気")
        .replaceAll("いべんと", "イベント"),
      found = findPlaces(q),
      options = candidates(q);
    if (/^(元に戻|取り消|ひとつ戻)/.test(q)) return [{ ...base, view: "map" }, ""];
    const state = { ...base, zoom: 0, all: false, blocked: null, answer: null },
      note = [];
    const shop = /出店|ポップアップ|カフェ/.test(q);
    const selling = /試食|品ぞろえ|品揃え|仕込み|販売|売上|販促|試す商品/.test(q);
    const survey = /調査|調べる場所|視察|聞き取り/.test(q);
    if (shop || selling || survey) state.goal = shop ? "shop" : selling ? "sales" : "city";
    else if (found.length && found.some((p) => !base.places.includes(p))) state.goal = null;
    const weekCompare = /先週|前週|前の週|開催日/.test(q) && /比べ|比較|差|増え|減っ|違|変化/.test(q);
    const rank = q.match(/([1-9])(?:番目|位)/);
    if (rank && base.view === "rank") {
      const chosen = order(base)[+rank[1] - 1];
      if (chosen) found.splice(0, found.length, chosen);
      else note.push("該当する順位の地点がありません。");
    }
    const clock = q.match(/(午後|午前)?(\d{1,2})時(?!間)|(?:^|\D)(\d{1,2}):00/);
    const shift = q.match(/(\d+)時間(後|前)/);
    const range = q.match(/(\d+)(?:時台?)?(?:~|〜|から|−|-|～)(\d+)時/);
    const period = /夕方/.test(q)
      ? [16, 18]
      : /夜/.test(q)
        ? [18, 23]
        : /午前|朝/.test(q)
          ? [6, 11]
          : /昼/.test(q)
            ? [11, 14]
            : /午後/.test(q)
              ? [12, 17]
              : /終日|一日|1日中/.test(q)
                ? [0, 23]
                : null;
    const band = q.match(/(\d+)代/),
      sex = /女性|女子/.test(q) ? 9 : /男性|男子/.test(q) ? 8 : null;
    const a = band ? +band[1] / 10 : /70歳以上/.test(q) ? 7 : /0~9歳|子供|子ども/.test(q) ? 0 : null;
    const group = /全体|全年代|全属性|解除|年齢を問わず/.test(q) && !q.includes("地図全体");
    const dm = q.match(/(?:(\d+)月)?(\d+)日(?!中|前|後)/) || q.match(/(\d+)\/(\d+)/);
    const changeDate = dm || /先週|前週|翌週|次の週|今週|土曜|昨日|今日|明日|日付|カレンダー/.test(q);
    if (dm) {
      const d = dates.find((d) => day(d) === +(dm[1] || 6) + "/" + +dm[2]);
      if (d) state.date = d;
      else note.push("収録日は6/6と6/13です。日付を選んでください。");
    } else if (/先週|前週/.test(q)) state.date = dates[0];
    else if (/翌週|次の週|今週/.test(q)) state.date = dates[1];
    else if (/昨日|今日|明日/.test(q)) note.push("収録日から選んでください。");
    if (found.length > 2) note.push("比較は2地点までです。");
    if (found.length) state.places = found.slice(0, 2);
    else if (options.length) state.places = [options[0]];
    const compare =
      !weekCompare &&
      (/比較|比べ|どっち|となら|違い|も追加|対比|^vs|差/.test(q) ||
        found.length === 2 ||
        (found.length === 1 && /と$/.test(q)));
    if (compare && state.places.length === 1 && !/催し|イベント|前週|先週/.test(q)) {
      state.places = pairFor(state.places, base.places);
      if (found.length && base.places.length === 1 && base.places[0] !== found[0] && !q.endsWith("と"))
        state.places.reverse();
    }
    if (range || (period && !clock)) {
      const [from, to] = range ? [+range[1], +range[2]] : period;
      if (from > to || to > 23) note.push("0〜23時の範囲で選んでください。");
      else Object.assign(state, { from, to, hour: from });
    } else if (clock || shift || /正午|次の時間|前の時間/.test(q)) {
      const n = clock ? +(clock[2] || clock[3]) : 0;
      const t = shift
        ? base.hour + (shift[2] === "後" ? 1 : -1) * +shift[1]
        : clock
          ? clock[1]
            ? (n % 12) + (clock[1] === "午後" ? 12 : 0)
            : n
          : /正午/.test(q)
            ? 12
            : base.hour + (q.includes("次") ? 1 : -1);
      if (t < 0 || t > 23 || (clock?.[1] && n > 12)) note.push("時刻は0〜23時で選んでください。");
      else Object.assign(state, { hour: t, from: 0, to: 23 });
    }
    if (a !== null && sex !== null) note.push("年代と性別は別集計です。どちらかを選んでください。");
    else if (a !== null && (!Number.isInteger(a) || a > 7))
      note.push("10代、20代、30代など10歳刻みで指定できます。70歳以上はひとつの区分です。");
    else if (a !== null || sex !== null || group) state.age = a ?? sex;
    const time = clock || shift || range || period || changeDate || /正午|時間|時刻/.test(q);
    const filter = band || sex !== null || a !== null || group || /年代|属性|性別|年齢/.test(q);
    const trend = /推移|変化|グラフ|時系列|時間別|時間帯別/.test(q);
    const high = /ピーク|ぴーく|いつ|何時|最大|一番|最も|混雑|混む/.test(q);
    const ranking =
      (!/同じ場所/.test(q) && /ランキング|ランク|上位|多い順|順位|トップ|どこ|場所/.test(q)) ||
      (!high && /人が多い|人通りが多い/.test(q));
    const transit = /電停|電車|トラム|市電/.test(q);
    const weather = /天気|気象|気温|雨|降水|日照|晴れ/.test(q);
    const eventQuery = /イベント|催し|スゴ技|何かあった|グランドプラザ/.test(q);
    const zoom = /ズームアウト|縮小|引いて|遠く/.test(q) ? -1 : /ズームイン|拡大|寄って|近づ/.test(q) ? 1 : 0;
    const all = /全域|全地点を表示|地図全体|全体を見渡/.test(q);
    const aggregate = /合計|総数|平均|累計/.test(q);
    const hourlyOnly = /時刻別|時間別|1時間ごと/.test(q);
    if (range || (period && !clock) || aggregate) state.metric = /平均/.test(q) ? "mean" : "sum";
    if (hourlyOnly || (!range && (clock || shift || /正午|次の時間|前の時間/.test(q)))) state.metric = "hour";
    if (eventQuery || weekCompare) {
      state.view = "event";
      const explicit = found.length || /同じ場所|この場所|選択中|この地点|その場所/.test(q);
      if (eventQuery && !explicit && (base.view === "home" || /会場の近く|会場最寄り|グランドプラザ/.test(q)))
        state.places = [byId(session.comparisonCameraId)];
      if (!dm) state.date = weekCompare || (eventQuery && /当日|開催日/.test(q)) ? session.dateJst : base.date;
    } else if (weather) state.view = "weather";
    else if (transit) Object.assign(state, { view: "tram", metric: "hour" });
    else if (all || zoom) Object.assign(state, { view: "map", all, zoom });
    else if (a !== null && sex !== null) state.view = "filter";
    else if ((ranking || (survey && !found.length)) && !rank && !compare) {
      state.view = "rank";
      state.area = /富山駅|駅周辺|駅エリア/.test(q)
        ? "1"
        : /総曲輪|西町/.test(q)
          ? "2"
          : /全域|全地点|市内全体/.test(q)
            ? null
            : base.view === "rank"
              ? base.area
              : null;
    } else if (high || trend) state.view = "chart";
    else if (shop && found.length < 2) {
      state.view = "compare";
      if (!found.length && base.view === "home") {
        state.places = ["09", "17"].map(byId);
        if (!time && !aggregate) Object.assign(state, { metric: "sum", from: 12, to: 14, hour: 12 });
      } else state.places = pairFor(state.places, base.places);
    } else if (compare && (/比較|比べ|どっち|違い|差/.test(q) || (!filter && !time))) state.view = "compare";
    else if (filter) state.view = base.view === "rank" && !found.length ? "rank" : "filter";
    else if (time || aggregate)
      state.view = (base.view === "tram" || base.view === "rank") && !found.length && !changeDate ? base.view : "when";
    else if (rank && base.view === "rank") state.view = "chart";
    else if (found.length || options.length || /地点|探す|検索|周辺|駅/.test(q)) state.view = "find";
    else if (/通過|人数|人流|人通り|何人|試食|品ぞろえ|品揃え|仕込み|販売|売上|販促/.test(q)) state.view = "chart";
    else state.view = "help";
    if (high && state.view === "chart" && !aggregate) state.metric = "peak";
    if (state.metric === "peak") state.hour = peak(state) ?? state.hour;
    state.blocked = limitations(q);
    if (state.blocked) return [state, ""];
    return [state, note.join(" ")];
  }
  // Evaluate the available UI capabilities separately from generating a reply.
  const consult =
    /おすすめ|オススメ|お勧め|向いて|向き|出店|カフェ|ポップアップ|下見|試食|品ぞろえ|品揃え|仕込|販売|販促|売上|現地調査|視察|作戦|戦略|対策|判断|企画|提案|アドバイス|どのよう|どうす|どう思|どうした|どう見|どうして|良さそう|よさそう|がいい|がよい|が良い|すべき|なぜ|何故|原因|理由|要因|背景|根拠|仮説|考察|解釈|傾向|分析して|説明して|教えてほしいこと|まとめ|要約|エージェント|相関|影響|計画|改善|増や|集客|見込み|気をつけ|見方|注意点|具体的/;
  const external =
    /店舗の営業時間|営業時間|駐車料金|家賃|賃料|出店料|空き店舗|空き物件|飲食店を|店名|口コミ|予約|ホテル|観光スポット|おすすめの店|おすすめのカフェ|ランチ|レストラン|運賃|乗り換え|乗換|バス停|ルート案内|道順|何分で|トイレ|駐車場の空き|リアルタイムの運行|予算|地価|競合店|人口|通行人の住所|経路案内|最短経路|徒歩何分|混雑の理由を断定/;
  const reason = /なぜ|なんで|何故|原因|理由|要因|背景|どうして|影響|相関|根拠/;
  const condition = (pl) => day(pl.date) + " ・ " + timeLabel(pl) + " ・ " + ageName(pl);
  const siteNames = (pl) => pl.places.map(name).join("、");
  function prepare(pl) {
    const next = { ...pl, answer: null };
    if (next.metric === "peak") next.hour = peak(next) ?? next.hour;
    if (next.view === "rank" && !next.blocked) {
      const first = order(next).slice(0, 2);
      if (first.length) next.places = first;
    }
    return next;
  }
  // The standard comparison card has a single time axis and ranks descending.
  // Check the requested dimensions before accepting that card as a complete answer.
  function resolveRequest(q, base, plan) {
    const answer = (task, operation, preview, extra = {}) => ({ task, operation, q, mode: "agent", preview, ...extra });
    const show = (task) => ({ task: prepare(task), mode: "component", q });
    const ask = (question, clarify) => answer(base, "clarify", "条件を確認", { issue: "clarify", question, clarify });
    const ordinal = q.match(/(\d+)(番目|位)/);
    const located = findPlaces(q).length > 0;
    const prevRank = base.view === "rank" ? base : log.findLast((x) => !x.issue && x.result.view === "rank")?.result;
    const stations = (x) => (x.area === "1" ? "富山駅周辺" : x.area === "2" ? "総曲輪・西町" : "全域");
    if (ordinal && prevRank && !located && !/上位|トップ/.test(q)) {
      const place = order(prevRank)[Number(ordinal[1]) - 1];
      if (!place) return ask("その順位の地点がありません。何位を見ますか？");
      const context = /\d時|\d代/.test(q)
        ? { ...prevRank, hour: plan.hour, age: plan.age, metric: plan.metric }
        : prevRank;
      return show({
        ...context,
        places: [place],
        view: /電停|トラム/.test(q) ? "tram" : "chart",
        metric: /電停|トラム/.test(q) ? "hour" : context.metric,
      });
    }
    const least = /一番少な|最も少な|最少|最小|少ない順|一番空い|最下位|一番人が少な/.test(q);
    const follow =
      last?.clarify === "least" && /上位|表示|画面|全体|全部|全域|全地点|駅周辺|エリア|すべて|全て|全\d+地点/.test(q);
    if ((least || follow) && !/何時|いつ|時間帯/.test(q)) {
      const top = q.match(/(?:上位|トップ)(\d+)?|表示中|画面/);
      const all = /全体|全部|全域|全地点|駅周辺|全て|すべて|エリア|全\d+地点/.test(q);
      const ctx = { ...base, view: "rank", area: /富山駅/.test(q) ? "1" : /総曲輪|西町/.test(q) ? "2" : base.area };
      if (/\d+時/.test(q)) Object.assign(ctx, { hour: plan.hour, metric: "hour" });
      if (/代|女性|男性/.test(q)) ctx.age = plan.age;
      if (!top && !all && base.view === "rank" && /その中|この中|それら|ここで/.test(q) && order(ctx).length > 5)
        return ask("表示中の上位5地点と、" + stations(ctx) + "の全対象地点のどちらで比べますか？", "least");
      const subset = !top && !all && !located && base.view !== "rank";
      return answer(ctx, "minimum", "少ない地点を確認", {
        count: top ? Number(top[1] || 5) : null,
        subset,
        scope: subset ? siteNames(base) : stations(ctx),
        context: condition(ctx) + "　" + (subset ? siteNames(base) : stations(ctx)),
      });
    }
    if (
      !located &&
      base.places.length === 2 &&
      /そっち|そちら|多い方|多かった方|少ない方|少なかった方|勝った方|おすすめの方/.test(q)
    ) {
      const [a, b] = base.places,
        x = read(base, a),
        y = read(base, b);
      if (x == null || y == null || x === y) return ask(name(a) + "と" + name(b) + "のどちらを見ますか？");
      const p = x > y !== /少な/.test(q) ? a : b;
      plan.places = [p];
      if (["help", "compare", "rank"].includes(plan.view)) plan.view = "chart";
    }
    const hasPeriod = /\d時|\d+:00|昼|朝|夕方|終日|午前|午後/.test(q);
    const source = {
      ...plan,
      places: located ? findPlaces(q).slice(0, 2) : plan.places.length === 1 ? plan.places : base.places,
      view: "chart",
      metric: hasPeriod ? plan.metric : base.metric,
    };
    const clocks = [...q.matchAll(/(午前|午後)?(\d{1,2})時(?!間)/g)].map((m) =>
      m[1] ? (+m[2] % 12) + (m[1] === "午後" ? 12 : 0) : +m[2],
    );
    const compareTimes = clocks.length >= 2 && /時台?(?:と|か(?!ら)|、|,|vs|・|より)/.test(q);
    const rate = /(何%|何パーセント|増加率|増減率|減少率|伸び率|変化率|何割|%で|パーセントで)/.test(q);
    const share = q.match(/(\d+(?:\.\d+)?)(%|パーセント|割)/);
    const best =
      /(?:1|一)時間(?:だけ|のみ|に|なら|を|限定)|どこで何時|何時にどこ|ベストな1時間/.test(q) &&
      !/時間後|時間前|1時間平均/.test(q);
    if (compareTimes) {
      if (clocks.some((t) => t > 23)) return ask("比較したい時刻を0〜23時で教えてください。");
      const slots = [...new Set(clocks)];
      if (slots.length !== 2) return ask("比較する時刻を2つ指定してください。");
      return answer(
        { ...source, metric: "hour", hour: slots.includes(base.hour) ? base.hour : slots[0] },
        "hours",
        "時刻を比較",
        { slots, rate, context: day(source.date) + " ・ " + slots.join("時台と") + "時台 ・ " + ageName(source) },
      );
    }
    if (share && !rate) {
      if (!/試食|準備|用意|個|配布|配る|仕込|サンプル/.test(q) && base.goal !== "sales")
        return ask("この割合で何を試算しますか？　例「通過数の5％分の試食を用意したい」");
      const ratio = +share[1] * (share[2] === "割" ? 10 : 1);
      if (ratio > 100) return ask("試算する割合を0〜100％で指定してください。");
      return answer({ ...source, goal: "sales" }, "share", "指定の割合で試算", { ratio });
    }
    if (rate) {
      if (base.view === "home" && !located && !/先週|前週|6\/6|6月6日/.test(q))
        return ask("どの地点の増減率を見ますか？　例「中央通りの13時を前週と比較」");
      return answer({ ...source, date: session.dateJst, view: "event" }, "rate", "前週からの増減率");
    }
    if (best) {
      const windowed = /\d時|昼|朝|夕方|終日|午前|午後/.test(q) ? plan : base;
      return answer(
        { ...source, from: windowed.from, to: windowed.to, metric: "hour" },
        "best",
        "地点と時間をまとめて比較",
        { context: day(source.date) + " ・ " + span(windowed) + "から1時間 ・ " + ageName(source) },
      );
    }
    if (!located && /そっち|そちら|多い方|少ない方/.test(q) && !consult.test(q)) return show(plan);
  }
  function computeReply(req) {
    const { task: pl, operation: op } = req;
    if (op === "clarify") return { title: req.question, body: "地図はそのままにしています。" };
    const refs = ["富山市 AIカメラ人流データ ・ " + ageName(pl) + "の延べ通過数"];
    const meta = { refs, locations: pl.places.map((p) => p.displayName) };
    const fail = (body) => ({ issue: "missing", title: "この条件では計算できません", body });
    const num = (n) => fmt(n) + units(pl);
    const pct = (a, b) =>
      a === 0
        ? "基準が0件のため算出不可"
        : a === b
          ? "変化なし"
          : fmt(Math.round(Math.abs((b - a) / a) * 1000) / 10) + "％" + (b > a ? "増" : "減");
    if (op === "minimum") {
      const sorted = req.subset
        ? pl.places.filter((p) => read(pl, p) != null).sort((a, b) => read(pl, b) - read(pl, a))
        : order(pl);
      const list = sorted.slice(0, req.count ?? sorted.length);
      if (!list.length) return fail("対象となる地点に観測値がありません。");
      const min = read(pl, list.at(-1)),
        ties = list.filter((p) => read(pl, p) === min);
      const focus = ties.length <= 2 ? { ...pl, view: "chart", places: ties } : prepare(pl);
      return {
        ...meta,
        locations: ties.map((x) => x.displayName),
        mapState: focus,
        label: "地点別の比較",
        title: ties.map(name).join("、") + "が最少の" + num(min),
        body:
          req.scope +
          "の" +
          (req.count ? "上位" : "有効") +
          list.length +
          "地点で比較しました。" +
          (ties.length > 2 ? "同数の地点が複数あるため、地図はランキングを維持しています。" : ""),
      };
    }
    if (op === "best") {
      const choices = [];
      for (const p of pl.places)
        for (let hour = pl.from; hour <= pl.to; hour++) {
          const n = read(pl, p, hour);
          if (n != null) choices.push({ p, hour, n });
        }
      choices.sort((a, b) => b.n - a.n);
      if (!choices.length) return fail("指定時間内に有効な観測値がありません。");
      const top = choices[0],
        ties = choices.filter((x) => x.n === top.n);
      refs.push(span(pl) + "の地点ごとの1時間値を比較。欠測は除外。");
      return {
        ...meta,
        mapState: { ...pl, hour: top.hour },
        label: "出店候補の比較",
        title: name(top.p) + "の" + top.hour + "時台が最多の" + num(top.n),
        body:
          span(pl) +
          "のうち、人通りを重視するならこの1時間が候補です。" +
          (ties.length > 1 ? "同数の候補がほかに" + (ties.length - 1) + "件あります。" : ""),
        table: {
          head: ["地点", "最多の時間帯", "通過数"],
          rows: pl.places.map((p) => {
            const v = choices.find((x) => x.p === p);
            return [name(p), v ? v.hour + "時台" : "—", v ? num(v.n) : "データなし"];
          }),
        },
        advice: "通過数は来店人数とは異なります。現地で立ち止まりやすさも確認しましょう。",
      };
    }
    if (op === "hours" || op === "rate") {
      const week = op === "rate",
        [t, u] = req.slots || [];
      const headings = week ? ["6/6", "6/13"] : [t + "時台", u + "時台"];
      const rows = pl.places.map((p) => {
        const { before: a, now: b } = week ? compareDays(pl, p) : { before: read(pl, p, t), now: read(pl, p, u) };
        const valid = a != null && b != null;
        return [
          name(p),
          a == null ? "—" : num(a),
          b == null ? "—" : num(b),
          valid ? (week || req.rate ? pct(a, b) : signed(delta(b, a)) + units(pl)) : "欠測",
        ];
      });
      if (rows.every((r) => r[3] === "欠測")) return fail("比較には両方の観測値が必要です。");
      const change = week || req.rate;
      refs.push(
        change
          ? "増減率は（後の値 − 基準値）÷ 基準値 × 100。小数第1位まで表示。"
          : "差は" + headings[1] + "から" + headings[0] + "を引いた値です。",
      );
      return {
        ...meta,
        slots: week ? null : req.slots,
        label: week ? "前週との比較" : "時間別の比較",
        condition: week ? condition(pl) : req.context,
        title: headings.join(" → ") + " の" + (change ? "増減率" : "通過数の差"),
        body: rows.map((r) => r[0] + "は" + r[3]).join("、") + "。",
        table: { head: ["地点", ...headings, change ? "増減率" : "差"], rows },
        advice: week ? "同じ時間帯の土曜日を比較しています。" : "",
      };
    }
    if (op === "share") {
      const rows = pl.places.map((p) => {
        const n = read(pl, p),
          v = (n * req.ratio) / 100;
        return [
          name(p),
          n == null ? "—" : num(n),
          n == null ? "欠測" : fmt(Math.round(v * 100) / 100),
          n == null ? "—" : fmt(Math.ceil(v)) + "個",
        ];
      });
      if (rows.every((r) => r[2] === "欠測")) return fail("試算に必要な通過数がありません。");
      refs.push("通過数 × " + req.ratio + "％。準備数は端数を切り上げ。");
      return {
        ...meta,
        label: "試食数の試算",
        title: rows.length === 1 ? "試食の目安は" + rows[0][3] : "地点ごとの試食数の目安",
        body: "通過数の" + req.ratio + "％に1個ずつ配る仮定で、端数を切り上げました。",
        table: { head: ["地点", "通過数", "× " + req.ratio + "％", "準備数"], rows },
        advice: "指定した割合による試算です。実際の需要は配布実績で確かめてください。",
      };
    }
  }

  function route(text, base) {
    const q = normalize(text);
    // Keep valid parts of an unresolved request without moving the map until the user clarifies.
    if (
      last?.resume &&
      last.result === base &&
      !findPlaces(q).length &&
      /代|女性|男性|全体|時|日|\d\/\d|通過数|比較|比べ|同じ条件/.test(q)
    )
      base = last.resume;
    const [plan, notice] = decide(text, base);
    const hasPlace = findPlaces(q).length > 0;
    const multi = /天気|気温|雨/.test(q) && /イベント|催し|電停|ランキング/.test(q);
    const explain =
      consult.test(q) || reason.test(q) || multi || /一言で|どう読む|どう考え|どこを選|どちらを選|どっちを選/.test(q);
    const noSource = external.test(q);
    const compareIntent = /出店|下見|売る|販売/.test(q);
    if (/前週|先週/.test(q) && /比べ|比較|差|増え|減っ|変化|違い/.test(q)) plan.view = "event";
    if (
      /同じ条件|そのまま|このまま|さっきの|その結果|その理由|その差/.test(q) &&
      !hasPlace &&
      !/ランキング|電停|イベント|天気|前週|先週/.test(q)
    ) {
      plan.places = base.places;
      plan.view = base.view === "home" ? "chart" : base.view;
    }
    if (
      (compareIntent || (explain && /どっち|どちら|おすすめ/.test(q))) &&
      base.view !== "home" &&
      !hasPlace &&
      !/ランキング|上位/.test(q)
    ) {
      plan.places = base.places;
      if (plan.view === "rank" && base.view !== "rank") plan.view = plan.places.length === 2 ? "compare" : "chart";
      if (plan.view === "compare" && plan.places.length === 1) plan.view = "chart";
    }
    if (/前週|先週/.test(q) && plan.view === "when" && base.view === "rank") plan.view = "rank";
    if (/^(そこ|その場所|ここ|同じ場所|同じ地点|そこの)/.test(q) && !hasPlace && !/順位|ランキング/.test(q)) {
      plan.places = base.places;
      if (plan.view === "rank") plan.view = base.view === "rank" ? "rank" : "chart";
    }
    if (plan.view === "help" && explain && base.view !== "home") plan.view = base.view;
    if (plan.view === "help" && /どっち|どちら/.test(q)) plan.view = base.places.length === 2 ? "compare" : "chart";
    if (multi && /イベント|催し/.test(q)) plan.view = "event";
    if (!plan.blocked && !notice && plan.age != null && !days.get(plan.date).hasAttributes) {
      return {
        task: plan,
        mode: "agent",
        issue: "notice",
        notice: "この収録版には年代・性別がありません。「全体で」と続けると同じ地点・時間帯で集計します。",
        q,
      };
    }
    if (!plan.blocked && !notice && !noSource) {
      const decision = resolveRequest(q, base, plan);
      if (decision) return decision;
    }
    const task = prepare(plan);
    const issue = plan.blocked
      ? "limit"
      : notice
        ? "notice"
        : noSource
          ? "outside"
          : plan.view === "help"
            ? "unknown"
            : null;
    const mode = issue || explain ? "agent" : "component";
    return { task, mode, issue, notice, q, multi };
  }
  function fallback(req, base) {
    const { task: pl, issue, q, notice, multi } = req;
    if (req.operation) return computeReply(req);
    if (issue === "limit") {
      const [title, body] = blockedCopy[pl.blocked];
      return {
        title,
        body,
        advice:
          pl.blocked === "future"
            ? "「6月13日の同じ時間は？」と続けると過去の実績を表示できます。"
            : pl.blocked === "path"
              ? "「2地点の通過数を比較」と入力すると、それぞれの人通りを確認できます。"
              : "",
      };
    }
    if (issue === "notice")
      return {
        title: "条件を確認させてください",
        body: notice,
        advice: /別集計/.test(notice) ? "「30代だけ」「女性だけ」のように続けてください。" : "",
      };
    if (issue === "outside")
      return {
        title: "このデータだけでは確認できません",
        body: "収録しているのは富山市中心部の通過数、天気、催し、路面電車の予定です。",
        advice: "「" + name(base.places[0]) + "の人通り」なら、時間ごとに確認できます。",
      };
    if (issue === "unknown") {
      if (/ありがとう|助かる/.test(q)) return { title: "どういたしまして。", body: "今の地図を残しておきます。" };
      return {
        title: "もう少し詳しく教えてください",
        body:
          base.view === "home"
            ? "どの場所で、何を知りたいですか？　「富山駅と総曲輪の人通りを比較」や「30代向けのカフェを出すなら？」のように書けます。"
            : siteNames(base) +
              "の条件を残しています。人通りの多い時間、前週との差、出店の相談など、どれを知りたいですか？",
      };
    }
    const reply = analyze(pl);
    if (!reply) return { title: "地図の範囲を変更しました", body: "" };
    if (reason.test(q) && pl.view !== "tram" && pl.view !== "rank" && pl.places.every((p) => read(pl, p) != null)) {
      const dayGap = pl.places.map((p) => compareDays(pl, p));
      const during =
        (rangeMode(pl) ? pl.from <= 15 && pl.to >= 10 : pl.hour >= 10 && pl.hour <= 15) &&
        pl.places.some((p) => p.locationId === "17");
      if (
        pl.goal === "shop" &&
        pl.places.length === 2 &&
        (/なぜそこ|その理由|おすすめの理由|選んだ理由|判断の根拠/.test(q) ||
          (/^(なぜ|なんで|どうして|理由は|根拠は)[?。]*$/.test(q) &&
            last?.mode === "agent" &&
            !last.issue &&
            base.view !== "event"))
      ) {
        reply.title = "下見先を選んだ根拠";
        reply.advice += " 通過数だけで売上の差は断定できません。";
      } else {
        reply.title = "通過数の差だけでは、原因は断定できません";
        if (dayGap.every((x) => x.diff != null)) {
          reply.body = pl.places
            .map(
              (p, i) =>
                name(p) +
                "は6/6の" +
                fmt(dayGap[i].before) +
                units(pl) +
                "から6/13の" +
                fmt(dayGap[i].now) +
                units(pl) +
                "に変わりました。",
            )
            .join("");
          reply.facts = [];
        }
        reply.advice = during
          ? "6/13は近くのグランドプラザで催しがあり、影響した可能性があります。催しのない別の土曜とも比べると、普段の傾向を確かめられます。"
          : "観測したのは土曜の2日間です。曜日をそろえた別の日のデータや、周辺施設・電停の利用状況も必要です。";
        if (during) reply.refs = [...new Set([...(reply.refs || []), event.eventName + " ・ 6/13 10:30〜16:00"])];
      }
    }
    if (/まとめ|要約|一言で/.test(q)) return { ...reply, facts: [], advice: "" };
    if (multi && pl.view === "event" && !rangeMode(pl) && /電停/.test(q)) {
      const trains = tramData(pl);
      if (trains) reply.facts.push(...trains.rows.map(([p, s]) => p + "の最寄り　" + s + "（予定）"));
    }
    return reply;
  }
  function concise(pl) {
    const a = pl.places[0],
      v = read(pl, a);
    const caption = pl.places.map((p) => name(p) + " " + fmt(read(pl, p)) + units(pl)).join("、");
    if (pl.view === "map")
      return pl.all ? "全域を表示しました。" : pl.zoom > 0 ? "地図を拡大しました。" : "地図を縮小しました。";
    if (pl.view === "event")
      return pl.places
        .map((p) => {
          const diff = compareDays(pl, p).diff;
          return (
            name(p) +
            (diff === null
              ? "は前週との比較に必要な値がそろいません。"
              : "は6/6に比べて6/13が" +
                (diff === 0 ? "同数" : fmt(Math.abs(diff)) + units(pl) + (diff > 0 ? "多かった" : "少なかった")) +
                "です。")
          );
        })
        .join("");
    if (pl.view === "tram")
      return (
        tramData(pl)
          ?.rows.map(([p, s]) => p + "の最寄りは" + s + "（予定）")
          .join("。") || "最寄りの電停を確認できません。"
      );
    if (pl.view === "rank") {
      const first = order(pl)[0];
      return first
        ? name(first) + "が" + fmt(read(pl, first)) + units(pl) + "で最多です。"
        : "この条件には有効な観測値がありません。";
    }
    if (pl.view === "weather") {
      const w = currentWeather(pl);
      return pl.hour + "時の富山は" + w.temp + "℃、降水量は" + w.rain + "mmです。";
    }
    if (pl.places.some((p) => read(pl, p) == null))
      return "この条件で集計できない地点があります。未計測の値はゼロに含めていません。";
    if (pl.metric === "peak")
      return span(pl) + "の" + (pl.places.length > 1 ? "2地点合計の" : "") + "ピークは" + pl.hour + "時台です。";
    if (pl.places.length === 1) return name(a) + "の延べ通過数は" + fmt(v) + units(pl) + "です。";
    const diff = delta(v, read(pl, pl.places[1]));
    return diff === 0
      ? caption + "で同数です。"
      : name(pl.places[diff > 0 ? 0 : 1]) + "が" + fmt(Math.abs(diff)) + units(pl) + "多いです。";
  }

  function tramData(pl) {
    return compareStops(pl.places, data.access, data.stops, days.get(pl.date).feed, pl.hour, "");
  }
  function analyze(pl) {
    const [a, b] = pl.places,
      time = timeLabel(pl),
      unit = units(pl),
      age = ageName(pl);
    const current = pl.places.map((p) => read(pl, p)),
      topHour = peak(pl);
    const week = pl.places.map((p) => compareDays(pl, p)),
      both = week.every((x) => x.diff != null);
    const w = currentWeather(pl),
      other = currentWeather({ ...pl, date: pl.date === dates[0] ? dates[1] : dates[0] });
    const facts = [],
      refs = [];
    let title = "",
      body = "",
      advice = "";
    const detail = (p) => p.displayName;
    const num = (v) => fmt(v) + unit;
    const totalMode = rangeMode(pl);
    if (pl.view === "map") return null;
    if (pl.view === "tram") {
      const info = tramData(pl);
      title = info ? pl.hour + "時台の発車予定" : "電停情報がありません";
      body = info?.rows.map(([p, r]) => p + "から最寄りは" + r + "。").join("") ?? "別の地点を選んでください。";
      advice = "距離は直線距離です。実際の乗降や混み具合は現地で確認してください。";
      refs.push("地点別電車アクセス、電停別の予定ダイヤ");
    } else if (pl.view === "rank") {
      const sorted = order(pl),
        leader = sorted[0];
      title = leader ? name(leader) + "が最多の" + num(read(pl, leader)) : "有効な観測地点がありません";
      body =
        (pl.area === "1" ? "富山駅周辺" : pl.area === "2" ? "総曲輪・西町" : "全域") +
        "の" +
        pool(pl).length +
        "地点中、" +
        sorted.length +
        "地点を比較。";
      if (sorted[1]) body += "2位は" + name(sorted[1]) + "で" + num(read(pl, sorted[1])) + "です。";
      advice = "上位の地点で歩道の幅や人の滞留を確認すると、現地調査の候補を絞れます。";
    } else if (pl.view === "event") {
      title =
        both && pl.places.length === 1 ? name(a) + "は前週比 " + signed(week[0].diff) + unit : "6/6 と 6/13 の比較";
      body = week
        .map(
          (x, i) =>
            name(pl.places[i]) +
            "は" +
            (x.diff == null
              ? "一部の値がなく比較できません。"
              : "6/6に" +
                num(x.before) +
                "、6/13に" +
                num(x.now) +
                (x.diff === 0 ? "で同数" : b ? "（" + signed(x.diff) + unit + "）" : "") +
                "でした。"),
        )
        .join("");
      if (!totalMode)
        body +=
          "" +
          pl.hour +
          "時の気温は前週" +
          currentWeather({ ...pl, date: dates[0] }).temp +
          "℃、当日" +
          currentWeather({ ...pl, date: dates[1] }).temp +
          "℃でした。";
      advice = "6/13はグランドプラザで催しがありました。差のすべてを催しの影響とは判断できません。";
      if (!pl.places.some((p) => p.locationId === session.comparisonCameraId))
        advice = "選択地点は会場最寄りではありません。" + advice;
      if (pl.goal === "sales") advice += "試食の反応は、同じ時間帯の配布数と購入数を記録して比べましょう。";
      refs.push(event.eventName + "（6/13 10:30〜16:00）と前週土曜日の同条件を照合");
      if (!totalMode) refs.push("気象庁 富山地方気象台");
    } else if (current.includes(null)) {
      const unavailable = pl.places.filter((p, i) => current[i] == null);
      title = "有効な値がそろいません";
      body = unavailable
        .map(
          (p) =>
            name(p) +
            (p.supportsAttributes === false && pl.age != null
              ? "は属性の集計に非対応です。"
              : "に欠測または未分類の時間があります。"),
        )
        .join("");
      advice = "データなしと通過数ゼロは区別しています。";
    } else {
      const diff = delta(current[0], current[1] ?? 0),
        winner = diff > 0 ? a : b;
      title = b
        ? diff === 0
          ? "2地点とも" + num(current[0])
          : name(winner) + "が" + num(Math.abs(diff)) + "多い"
        : name(a) + "の通過数は" + num(current[0]);
      const periodText = totalMode ? span(pl) + (pl.metric === "sum" ? "の合計" : "の1時間平均") : pl.hour + "時台";
      body =
        day(pl.date) +
        "の" +
        periodText +
        "で、" +
        age +
        "の延べ通過数は" +
        pl.places.map((p, i) => name(p) + "が" + num(current[i])).join("、") +
        "でした。";
      if (pl.view === "weather") {
        body +=
          pl.hour + "時の気温は" + w.temp + "℃、降水量は" + w.rain + "mm。もう一方の土曜は" + other.temp + "℃でした。";
        refs.push("気象庁 富山地方気象台（選択中の時刻）");
      } else if (pl.metric === "peak" && topHour != null) {
        title = span(pl) + "の" + (b ? "2地点合計" : "通過数") + "ピークは" + topHour + "時台";
      } else if (totalMode && b) {
        const wins = [[], []];
        for (let i = pl.from; i <= pl.to; i++) {
          const gap = read(pl, a, i) - read(pl, b, i);
          if (gap) wins[gap > 0 ? 0 : 1].push(i);
        }
        if (wins.every((x) => x.length) && pl.to - pl.from <= 5) {
          const slot = (times) => times.join("・") + "時台";
          body += slot(wins[0]) + "は" + name(a) + "、" + slot(wins[1]) + "は" + name(b) + "が上回りました。";
        } else
          body +=
            name(a) + "が上回ったのは" + wins[0].length + "時間、" + name(b) + "は" + wins[1].length + "時間です。";
      }
      if (both && pl.date === dates[1]) {
        facts.push("前週比　" + week.map((x, i) => name(pl.places[i]) + " " + signed(x.diff) + " " + unit).join(" / "));
      }
      if (
        pl.date === session.dateJst &&
        pl.places.some((p) => p.locationId === "17") &&
        (totalMode ? pl.from <= 15 && pl.to >= 10 : pl.hour >= 10 && pl.hour <= 15)
      ) {
        advice = "この時間帯には総曲輪の近くで催しがありました。前週とも比べてみましょう。";
        refs.push(event.eventName + "（グランドプラザ）");
      } else advice = "観測地点を通った延べ件数です。来店人数や売上は分かりません。";
      if (pl.goal === "shop" && b && diff) {
        title = "下見するなら、まず" + name(winner) + "へ";
        const prior = week[0].before - week[1].before;
        const stable = both && pl.date === dates[1] && Math.sign(diff) === Math.sign(prior);
        advice =
          (stable
            ? "前週も" +
              name(winner) +
              "が" +
              num(Math.abs(delta(week[0].before, week[1].before))) +
              "多く、両日とも同じ地点が上回っています。"
            : "人通りを重視した場合の候補です。") +
          (pl.date === dates[1] && pl.places.some((p) => p.locationId === "17")
            ? "6/13は総曲輪で催しもあったため、"
            : "") +
          "現地で店の見え方と立ち止まりやすさを確認しましょう。";
      }
      if (pl.goal === "sales")
        advice =
          "通過数から商品の好みや販売数は分かりません。少量の試食を用意し、配布数と購入数を同じ時間帯で記録してみましょう。";
      if (pl.goal === "city") advice = "歩行者の流れと滞留状況を現地で確認し、予定ダイヤと照らし合わせましょう。";
    }
    if (pl.view !== "tram") {
      refs.unshift("富山市 AI カメラ人流データ ・ " + age + "の延べ通過数");
      if (totalMode)
        refs.push(
          span(pl) +
            "の" +
            (pl.to - pl.from + 1) +
            "時間" +
            (pl.metric === "mean" ? "平均（小数第1位）" : "合計") +
            "。1時間でも値が欠けると集計対象外。",
        );
      if (pl.metric === "peak") refs.push("全地点の値がそろった時刻を比較。同数の場合は最初の時刻。");
      if (facts.length) refs.push("前週比は6/13から6/6の同じ条件の値を引いた差");
    }
    return { title, body, advice, refs, facts, locations: pl.places.map(detail) };
  }

  return {
    delta,
    signed,
    name,
    fmt,
    day,
    byId,
    rangeMode,
    metricName,
    span,
    timeLabel,
    units,
    read,
    pool,
    order,
    hours,
    planMap,
    compareDays,
    peak,
    normalize,
    candidates,
    pairFor,
    condition,
    siteNames,
    prepare,
    route,
    fallback,
    concise,
    tramData,
  };
}
