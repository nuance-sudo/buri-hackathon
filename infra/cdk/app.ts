import { App, BootstraplessSynthesizer } from "aws-cdk-lib";
import { ToyamaPulseApiStack } from "./toyama-pulse-api-stack";

const app = new App();
const deployMode = app.node.tryGetContext("deployMode") ?? "aws";
if (!["aws", "emulator", "preview", "public"].includes(deployMode)) throw new Error("Invalid deployMode");
const publicSite = deployMode === "public";
const preview = publicSite || deployMode === "preview";
const emulator = deployMode === "emulator";
const allowedOrigin = app.node.tryGetContext("allowedOrigin");
new ToyamaPulseApiStack(app, publicSite ? "KanburiPublic" : preview ? "ToyamaPulsePreview" : "ToyamaPulseApiStack", {
  preview, publicSite,
  ...(preview ? { env: { region: "ap-northeast-1" } } : {}),
  emulator,
  allowedOrigin,
  toyamaSha256: app.node.tryGetContext("toyamaSha256"),
  eventAreas: app.node.tryGetContext("eventAreas") === "true",
  eventBucket: app.node.tryGetContext("eventBucket"),
  dailyBucket: app.node.tryGetContext("dailyBucket"),
  ...(emulator ? {
    env: { account: "000000000000", region: "us-east-1" },
    synthesizer: new BootstraplessSynthesizer(),
  } : {}),
});
