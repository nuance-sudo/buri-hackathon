import { App, BootstraplessSynthesizer } from "aws-cdk-lib";
import { ToyamaPulseApiStack } from "./toyama-pulse-api-stack";

const app = new App();
const deployMode = app.node.tryGetContext("deployMode") ?? "aws";
if (!["aws", "emulator", "preview"].includes(deployMode)) throw new Error("Invalid deployMode");
const preview = deployMode === "preview";
const emulator = deployMode === "emulator";
const allowedOrigin = app.node.tryGetContext("allowedOrigin");
new ToyamaPulseApiStack(app, preview ? "ToyamaPulsePreview" : "ToyamaPulseApiStack", {
  preview,
  ...(preview ? { env: { region: "ap-northeast-1" } } : {}),
  emulator,
  allowedOrigin,
  toyamaSha256: app.node.tryGetContext("toyamaSha256"),
  dailyBucket: app.node.tryGetContext("dailyBucket"),
  ...(emulator ? {
    env: { account: "000000000000", region: "us-east-1" },
    synthesizer: new BootstraplessSynthesizer(),
  } : {}),
});
