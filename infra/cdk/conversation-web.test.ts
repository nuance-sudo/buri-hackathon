import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { App } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { conversationWebStack } from "./conversation-web";

function directApp() {
  return new App({ context: { apiDistributionId: "direct" } });
}

const env = {
  CDK_DEFAULT_ACCOUNT: "000000000000", WEB_ORIGIN: "https://preview.example.amplifyapp.com",
  VITE_COGNITO_CLIENT_ID: "testclient", VITE_COGNITO_POOL_ID: "ap-northeast-1_example",
  OPENAI_SECRET_ARN: "arn:aws:secretsmanager:ap-northeast-1:000000000000:secret:fixture",
  TRIAL_TABLE: "ToyamaPulseConversation-TrialA0000000-fixture", TRIAL_END_MS: String(Date.now() + 60_000),
};

test("only the conversation endpoint moves and both functions use the same trial", t => {
  const dir = mkdtempSync(join(tmpdir(), "conversation-web-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "index.js"), "// fixture");
  const template = Template.fromStack(conversationWebStack(new App(), env, dir));
  template.resourceCountIs("AWS::DynamoDB::Table", 0);
  template.resourceCountIs("AWS::ApiGatewayV2::Api", 0);
  template.resourceCountIs("AWS::Lambda::WebFunction", 1);
  template.resourceCountIs("AWS::Lambda::ResourcePolicy", 0);
  template.hasResourceProperties("AWS::Lambda::WebFunctionEndpoint", {
    AuthType: "ApplicationManaged", EndpointType: "HomeRegion",
    ScalingConfig: { MaxEnvironments: 2 }, ThrottleConfig: { RateLimit: 100 },
  });
  template.hasResourceProperties("AWS::Lambda::WebFunctionRevision", {
    ServiceConfig: {
      EnvironmentVariables: {
        CLIENT_ID: env.VITE_COGNITO_CLIENT_ID, USER_POOL_ID: env.VITE_COGNITO_POOL_ID,
        WEB_ORIGIN: env.WEB_ORIGIN, TRIAL_TABLE: env.TRIAL_TABLE, TRIAL_END_MS: env.TRIAL_END_MS,
        MODEL_ID: "jp.amazon.nova-2-lite-v1:0", SECRET_ARN: env.OPENAI_SECRET_ARN,
      },
      MaxConcurrencyPerEnvironment: 4,
    },
  });
});

test("requires the existing conversation trial table and a live deadline", () => {
  for (const table of [undefined, "UnrelatedTable"]) {
    assert.throws(() => conversationWebStack(new App(), { ...env, TRIAL_TABLE: table }), /CounterTable/);
  }
  assert.throws(() => conversationWebStack(new App(), { ...env, TRIAL_END_MS: "1000000000000" }), /trial window/);
});

test("public mode uses an independent stack with daily TTL and dedicated event budget", t => {
  const dir = mkdtempSync(join(tmpdir(), "conversation-event-web-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "index.js"), "// fixture");
  const publicEnv = { ...env, PUBLIC_EVENT: "burikaigi2027", TRIAL_END_MS: undefined, TRIAL_TABLE: undefined };
  assert.throws(() => conversationWebStack(new App(), publicEnv, dir), /require apiDistributionId/);
  const stack = conversationWebStack(directApp(), publicEnv, dir);
  assert.equal(stack.stackName, "ToyamaPulseEventConversationWeb");
  const template = Template.fromStack(stack);
  template.resourceCountIs("AWS::Lambda::ResourcePolicy", 0);
  template.hasResourceProperties("AWS::Lambda::WebFunctionEndpoint", { AuthType: "ApplicationManaged" });
  template.resourceCountIs("AWS::DynamoDB::Table", 2);
  template.hasResourceProperties("AWS::DynamoDB::Table", { TimeToLiveSpecification: { AttributeName: "expiresAt", Enabled: true } });
  const [revision] = Object.values(template.findResources("AWS::Lambda::WebFunctionRevision"));
  const vars = revision.Properties.ServiceConfig.EnvironmentVariables;
  assert.equal(vars.PUBLIC_EVENT, "burikaigi2027");
  assert.equal(vars.ASSIST_RESPONSES_MODEL, undefined);
  assert.equal(vars.TRIAL_END_MS, undefined);
  assert.notDeepEqual(vars.TRIAL_TABLE, vars.EVENT_TRIAL_TABLE);
  const policies = Object.values(template.findResources("AWS::IAM::Policy"));
  const checks = policies.flatMap(p => p.Properties.PolicyDocument.Statement)
    .filter(s => s.Action === "dynamodb:ConditionCheckItem");
  assert.deepEqual(checks, [{ Action: "dynamodb:ConditionCheckItem", Effect: "Allow",
    Resource: { "Fn::GetAtt": [vars.TRIAL_TABLE.Ref, "Arn"] } }]);
  assert.throws(() => conversationWebStack(new App(), { ...publicEnv, TRIAL_TABLE: env.TRIAL_TABLE }, dir), /dedicated counters/);
  assert.throws(() => conversationWebStack(new App(), { ...publicEnv, PUBLIC_EVENT: "unexpected" }, dir), /Invalid public event mode/);
});

test("only the specified distribution can invoke the public conversation endpoint through CloudFront", t => {
  const dir = mkdtempSync(join(tmpdir(), "conversation-edge-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "index.js"), "// fixture");
  const publicEnv = { ...env, PUBLIC_EVENT: "burikaigi2027", TRIAL_END_MS: undefined, TRIAL_TABLE: undefined };
  const edgeApp = () => new App({ context: { apiDistributionId: "E123456789ABC" } });
  assert.throws(() => conversationWebStack(edgeApp(), env, dir), /apiDistributionId requires a public stack/);
  assert.throws(() => conversationWebStack(directApp(), env, dir), /apiDistributionId requires a public stack/);
  const template = Template.fromStack(conversationWebStack(edgeApp(), publicEnv, dir));
  template.hasResourceProperties("AWS::Lambda::WebFunctionEndpoint", {
    AuthType: "IamAuth", EndpointType: "HomeRegion",
    ScalingConfig: { MaxEnvironments: 2 }, ThrottleConfig: { RateLimit: 100 },
  });
  const [endpoint] = Object.keys(template.findResources("AWS::Lambda::WebFunctionEndpoint"));
  const [policy] = Object.values(template.findResources("AWS::Lambda::ResourcePolicy"));
  assert.deepEqual(policy.Properties.PolicyDocument.Statement, [{
    Sid: "0", Effect: "Allow", Principal: { Service: "cloudfront.amazonaws.com" },
    Action: "lambda:InvokeWebFunctionEndpoint", Resource: { "Fn::GetAtt": [endpoint, "EndpointArn"] },
    Condition: { StringEquals: { "aws:SourceArn": {
      "Fn::Join": ["", ["arn:", { Ref: "AWS::Partition" }, ":cloudfront::000000000000:distribution/E123456789ABC"]],
    } } },
  }]);
});

test("Responses requires an explicit approved model on the public conversation stack", t => {
  const dir = mkdtempSync(join(tmpdir(), "conversation-responses-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "index.js"), "// fixture");
  const publicEnv = { ...env, PUBLIC_EVENT: "burikaigi2027", TRIAL_END_MS: undefined, TRIAL_TABLE: undefined };
  const approved = { ASSIST_RESPONSES_MODEL: "gpt-6-luna" };
  assert.throws(() => conversationWebStack(new App(), { ...env, ...approved }, dir), /ASSIST_RESPONSES_MODEL/);
  for (const model of ["", "gpt-5.4-mini", "gpt-6-luna "]) {
    assert.throws(() => conversationWebStack(new App(), { ...publicEnv, ASSIST_RESPONSES_MODEL: model }, dir),
      /ASSIST_RESPONSES_MODEL/);
  }
  const template = Template.fromStack(conversationWebStack(directApp(), { ...publicEnv, ...approved }, dir));
  template.resourceCountIs("AWS::Lambda::WebFunction", 1);
  template.resourceCountIs("AWS::DynamoDB::Table", 2);
  template.hasResourceProperties("AWS::Lambda::WebFunctionRevision", {
    ServiceConfig: { EnvironmentVariables: { ...approved, SECRET_ARN: env.OPENAI_SECRET_ARN } },
  });
  assert(!JSON.stringify(template.toJSON()).includes("ASSIST_RESPONSES_ENABLED"));
  const enabled = { ...approved, ASSIST_RESPONSES_ENABLED:"true" };
  Template.fromStack(conversationWebStack(directApp(), { ...publicEnv, ...enabled }, dir))
    .hasResourceProperties("AWS::Lambda::WebFunctionRevision", {
      ServiceConfig: { EnvironmentVariables: enabled },
    });
});

test("additional inference is opt-in with a validated review threshold", t => {
  const dir = mkdtempSync(join(tmpdir(), "conversation-review-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "index.js"), "// fixture");
  for (const value of ["", "NaN", "-0.1", "1.1"]) {
    assert.throws(() => conversationWebStack(new App(), { ...env, CONVERSATION_REVIEW_THRESHOLD: value }, dir), /threshold/);
  }
  for (const value of [undefined, "0.82"]) {
    const stack = conversationWebStack(new App(), { ...env, CONVERSATION_REVIEW_THRESHOLD: value }, dir);
    const [revision] = Object.values(Template.fromStack(stack).findResources("AWS::Lambda::WebFunctionRevision"));
    assert.equal(revision.Properties.ServiceConfig.EnvironmentVariables.CONVERSATION_REVIEW_THRESHOLD, value);
  }
});

test("the fixed Harness can only be enabled for a private trial", t => {
  const dir = mkdtempSync(join(tmpdir(), "conversation-fixed-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "index.js"), "// fixture");
  const fixed = { ...env, STRANDS_ANALYSIS: "fixed" };
  const template = Template.fromStack(conversationWebStack(new App(), fixed, dir));
  template.hasResourceProperties("AWS::Lambda::WebFunctionRevision", {
    ServiceConfig: { EnvironmentVariables: { STRANDS_ANALYSIS: "fixed" } },
  });
  assert.throws(() => conversationWebStack(new App(), { ...fixed, PUBLIC_EVENT: "burikaigi2027" }), /private trials/);
  assert.throws(() => conversationWebStack(new App(), { ...fixed, STRANDS_ANALYSIS: "live" }), /private trials/);
});
