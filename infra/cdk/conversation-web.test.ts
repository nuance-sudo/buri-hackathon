import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { App } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { conversationWebStack } from "./conversation-web";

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
  const stack = conversationWebStack(new App(), publicEnv, dir);
  assert.equal(stack.stackName, "ToyamaPulseEventConversationWeb");
  const template = Template.fromStack(stack);
  template.resourceCountIs("AWS::DynamoDB::Table", 2);
  template.hasResourceProperties("AWS::DynamoDB::Table", { TimeToLiveSpecification: { AttributeName: "expiresAt", Enabled: true } });
  const [revision] = Object.values(template.findResources("AWS::Lambda::WebFunctionRevision"));
  const vars = revision.Properties.ServiceConfig.EnvironmentVariables;
  assert.equal(vars.PUBLIC_EVENT, "burikaigi2027");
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

test("nova Harness is public opt-in and may read only the current public ZIP", t => {
  const dir = mkdtempSync(join(tmpdir(), "conversation-nova-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "index.js"), "// fixture");
  const bucket = "kanburipublic-snapshotbucket1234abcd-abc123def456";
  const publicEnv = { ...env, PUBLIC_EVENT: "burikaigi2027", TRIAL_END_MS: undefined, TRIAL_TABLE: undefined };
  const nova = { ...publicEnv, STRANDS_ANALYSIS: "nova", ANALYSIS_BUCKET: bucket };
  assert.throws(() => conversationWebStack(new App(), { ...env, STRANDS_ANALYSIS: "nova", ANALYSIS_BUCKET: bucket }, dir),
    /nova public mode/);
  for (const invalid of [undefined, "", "private-bucket", bucket + "/daily/preview.zip", bucket + "*",
    "kanburipublic-snapshotbucket1234ABCD-abc123def456"]) {
    assert.throws(() => conversationWebStack(new App(), { ...nova, ANALYSIS_BUCKET: invalid }, dir),
      /SnapshotBucketName/);
  }

  const baseline = Template.fromStack(conversationWebStack(new App(), publicEnv, dir)).toJSON();
  const disabled = Template.fromStack(conversationWebStack(new App(), { ...publicEnv, ANALYSIS_BUCKET: bucket }, dir)).toJSON();
  assert.deepEqual(disabled, baseline);
  const enabled = Template.fromStack(conversationWebStack(new App(), nova, dir)).toJSON();
  const resources = Object.values<any>(enabled.Resources);
  const [revision] = resources.filter(resource => resource.Type === "AWS::Lambda::WebFunctionRevision");
  const [copy] = resources.filter(resource => resource.Type === "Custom::S3ObjectCopy");
  for (const config of [revision.Properties.ServiceConfig, copy.Properties.Configuration.ServiceConfig]) {
    const vars = config.EnvironmentVariables;
    assert.equal(vars.STRANDS_ANALYSIS, "nova");
    assert.equal(vars.ANALYSIS_BUCKET, bucket);
    delete vars.STRANDS_ANALYSIS;
    delete vars.ANALYSIS_BUCKET;
  }

  // Removing the new grant and flags must reproduce the existing stack exactly.
  // The domestic model, counters, endpoint and all other permissions are unchanged.
  const policies = resources.filter(resource => resource.Type === "AWS::IAM::Policy");
  const grants = [];
  for (const policy of policies) {
    const statements = policy.Properties.PolicyDocument.Statement;
    grants.push(...statements.filter((statement: { Resource: unknown }) =>
      statement.Resource === `arn:aws:s3:::${bucket}/daily/preview.zip`));
    policy.Properties.PolicyDocument.Statement = statements.filter((statement: { Resource: unknown }) =>
      statement.Resource !== `arn:aws:s3:::${bucket}/daily/preview.zip`);
  }
  assert.deepEqual(grants, [{
    Action: "s3:GetObject", Effect: "Allow", Resource: `arn:aws:s3:::${bucket}/daily/preview.zip`,
  }]);
  assert.deepEqual(enabled, baseline);
});
