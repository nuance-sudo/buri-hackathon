// A shadow decision is made before executing the turn. No case IDs or labels.
export const question = {
  type: "choice", name: "route",
  instructions: "富山市の通行量地図。history は古い順で、手動操作も含む。base は現在の条件。" +
    "今回の text を解決するために必要な処理を一つ選ぶ。過去に誤答があっても最新の明示指定を優先。" +
    "既知の操作で処理できれば言語モデルに任せない。必須情報を復元できないときだけ確認する。",
  choices: Object.entries({
    execute: "通常の集計、明示的な訂正や解除、直前の条件で一意に決まる操作",
    restore: "以前の地図から指定された項目を復元。他の条件は維持",
    reuse: "会話中の比較対象や直近の二日を再利用し、必要なら時刻などを変更して比較",
    interpret: "複数の発話を組み合わせる必要があり、単純な復元や比較の再利用では解釈できない。LLMで再解釈",
    analyze: "理由、天気との関係、背景などを分析エージェントに調査依頼",
    clarify: "必須の条件が不足、矛盾、または利用不能で、地図を維持して利用者に確認",
  }).map(([value, description]) => ({ value, description })),
};

export function gate(text, risk, history) {
  const q = text.normalize("NFKC").replace(/\s/g, "");
  if (risk) return risk;
  if (/どうして|なぜ|理由|原因|要因|背景|影響|関係し|何が効/.test(q)) return "analysis";
  if (/最初|さっき|以前|元の|前に見|ひとつ前|一つ前/.test(q)) return "reference";
  if (/やっぱ|やはり|じゃなく|ではなく|訂正|言いかけ|けど|しないで|取り消|いらない/.test(q)) return "edit";
  if (history.length && /両日|この違い|この差|その差|何パーセント|翌日|^(比較|比べ|差は)|あれ|例の/.test(q)) return "context";
  if (/から(?:の)?(?:合計|平均)|ままで予測/.test(q)) return "missing";
}

export function requests(dialogues, predictions) {
  const batch = [];
  let n = 0;
  for (const d of dialogues) {
    const history = [];
    for (const { id, input } of d.turns) {
      const row = predictions[n++];
      if (row?.id !== id) throw Error("Unexpected replay order");
      if (input.type === "say") {
        const reason = gate(input.text, row.risk, history);
        if (reason) batch.push({ id, reason, input: { history: history.slice(), base: row.before, text: input.text } });
      }
      history.push({ input, result: row.actual });
    }
  }
  if (n !== predictions.length) throw Error("Extra replay rows");
  return batch;
}

export function selected(answer) {
  const route = answer?.route?.choice;
  if (!question.choices.some(c => c.value === route)) throw Error("Invalid route");
  return route;
}
