// Lambda loads index.js as CommonJS. Begin listening before the first model load.
(async () => {
  const { engine } = await import("./engine.mjs");
  const { server } = await import("./web.mjs");
  const { join } = await import("node:path");
  const { readFileSync } = await import("node:fs");
  const [host, port] = process.env.AWS_LAMBDA_HTTP_ENDPOINT.split(":");
  const quant = readFileSync(join(__dirname, "quant.txt"), "utf8").trim();
  const model = engine(join(__dirname, "llama-server"), join(__dirname, "model.gguf"), quant,
    Number(port) === 17233 ? 17234 : 17233);
  server(model).listen(Number(port), host);
  process.on("exit", () => model.close());
  process.on("SIGTERM", () => process.exit(0));
})();
