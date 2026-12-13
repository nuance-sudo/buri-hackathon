import { readFileSync } from "node:fs";
import { prepareGpu, saveGpu } from "./gpu.js";
const [root, through] = process.argv.slice(2);
const request = JSON.parse(readFileSync(0, "utf8"));
if (request.action === "gpu-input") console.log(JSON.stringify(prepareGpu(root, through)));
else if (request.action === "gpu-save") console.log(JSON.stringify(saveGpu(root, through, request.meta, request.output)));
else throw new Error("Unexpected GPU action");
