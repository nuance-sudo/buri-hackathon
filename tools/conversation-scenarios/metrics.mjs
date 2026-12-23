// Each rate carries its numerator and denominator. Environment failures are
// reported separately by the runner, and every other attempted trial counts.
const rate = (rows, test) => ({ count: rows.filter(test).length, total: rows.length });

function groupBy(rows, key, summarize) {
  const groups = new Map();
  for (const row of rows) {
    const name = key(row);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(row);
  }
  return Object.fromEntries([...groups].map(([name, group]) => [name, summarize(group)]));
}

function fixedMetrics(scores) {
  const conditions = score => score.conditions && score.next !== false;
  return {
    intent: rate(scores, score => score.intent),
    conditions: rate(scores, conditions),
    display: rate(scores, score => score.display),
    delegation: rate(scores, score => score.delegation),
    all: rate(scores, score => score.intent && conditions(score) && score.display && score.delegation),
  };
}

function purposeMetrics(rows) {
  const fixed = rows.filter(row => row.type === "fixed").flatMap(row => row.scores);
  const free = rows.filter(row => row.type === "free");
  return { fixed: fixedMetrics(fixed), free: { goal: rate(free, row => row.status === "passed") } };
}

function freeTrial(row) {
  // Only operations from the actor's action stream count. Initial setup and
  // the final request used to check the inherited conditions are outside it.
  const operations = row.steps.filter(step => step.operation);
  const ask = operations.some(step => step.command.action === "ask" && step.operation.ok);
  const ui = operations.some(step => ["click", "fill", "select"].includes(step.command.action) && step.operation.ok);
  const submit = operations.some(step => step.events?.some(event => event.input?.phase === "submit"));
  const path = ask && ui ? "mixed" : ask ? "conversation" : ui ? "ui" : "none";
  return { ...row, operations, ask, ui, submit, path };
}

function styleMetrics(rows) {
  const operations = rows.flatMap(row => row.operations);
  return {
    goal: rate(rows, row => row.status === "passed"),
    rejected: rate(rows.flatMap(row => row.steps), step => step.rejected),
    ask: rate(rows, row => row.ask),
    ui: rate(rows, row => row.ui),
    both: rate(rows, row => row.ask && row.ui),
    operation: rate(operations, step => step.operation.ok),
    actions: { count: operations.length, trials: rows.length },
    uncheckedAsk: rate(rows, row => !row.ask),
    uncheckedUI: rate(rows, row => !row.ui),
    uncheckedSubmit: rate(rows, row => !row.submit),
  };
}

export function dimensions(rows) {
  const valid = rows.filter(row => row.status !== "environment" && row.status !== "budget");
  const fixed = valid.filter(row => row.type === "fixed").flatMap(row => row.scores);
  const free = valid.filter(row => row.type === "free").map(freeTrial);
  return {
    byFamily: groupBy(valid, row => row.family ?? "regression", purposeMetrics),
    byPurpose: groupBy(valid, row => row.purpose ?? "unspecified", purposeMetrics),
    bySkill: groupBy(fixed, score => score.skill ?? "unspecified", fixedMetrics),
    byStyle: groupBy(free, row => row.style ?? "mixed", styleMetrics),
    paths: Object.fromEntries(["conversation", "ui", "mixed", "none"].map(path => [
      path, rate(free, row => row.path === path),
    ])),
  };
}
