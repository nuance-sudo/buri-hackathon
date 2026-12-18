import { comparisonInput } from "./event-comparison.js";

const [, , root, day] = process.argv;
if (!root || !day) throw new Error("Expected ledger path and target day");
console.log(JSON.stringify(comparisonInput(root, day)));
