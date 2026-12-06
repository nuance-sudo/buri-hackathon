import { App, BootstraplessSynthesizer } from "aws-cdk-lib";
import { ToyamaPulseApiStack } from "./toyama-pulse-api-stack";

const app = new App();
const deployMode = app.node.tryGetContext("deployMode") ?? "aws";
if (deployMode !== "aws" && deployMode !== "emulator") throw new Error("deployMode must be aws or emulator");
const emulator = deployMode === "emulator";
const allowedOrigin = app.node.tryGetContext("allowedOrigin");
new ToyamaPulseApiStack(app, "ToyamaPulseApiStack", {
  emulator,
  allowedOrigin,
  ...(emulator ? {
    env: { account: "000000000000", region: "us-east-1" },
    synthesizer: new BootstraplessSynthesizer(),
  } : {}),
});
