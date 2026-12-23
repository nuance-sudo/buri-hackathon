import { build } from "esbuild";

// Keep the optional Harness off the normal cold-start path. Split dynamic
// imports so unused providers and sandbox tools need no optional native peers.
const common = { bundle: true, platform: "node", target: "node24", outdir: "dist/conversation-web" };
await build({ ...common, entryPoints: { index: "src/conversation/web-entry.ts" },
  format: "cjs", define: { "import.meta.url": "undefined" }, external: ["./harness.mjs"] });
await build({ ...common, entryPoints: ["src/conversation/harness.mts"], format: "esm",
  splitting: true, outExtension: { ".js": ".mjs" },
  banner: { js: "import { createRequire as makeRequire } from 'node:module'; const require = makeRequire(import.meta.url);" },
  external: ["openai", "@anthropic-ai/sdk", "@google/genai", "@aws/bedrock-token-generator", "esbuild", "tsx",
    "@pydantic/monty", "@cedar-policy/*", "@aws-sdk/client-s3vectors"] });

await import("./copy-conversation-dictionary.mjs");
