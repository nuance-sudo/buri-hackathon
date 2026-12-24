import { gate, question } from "../../../src/conversation/direct/dispatch.mjs";
export { gate, question };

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
