import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { eventMcpStack } from "./event-mcp";

function fixture(enabled = false, output = "map-snapshots") {
  const dir = mkdtempSync(join(tmpdir(), "event-mcp-"));
  try {
    const app = new App({ outdir: join(dir, "assembly") });
    const zip = join(dir, "intake.zip");
    // ZIP signature + end-of-central-directory. Full builds use the actual MCP ZIP.
    writeFileSync(zip, Buffer.concat([Buffer.from("504b0506", "hex"), Buffer.alloc(18)]));
    const stack = eventMcpStack(app, zip, enabled ? zip : undefined, output);
    assert.equal(stack.region, "ap-northeast-1");
    assert.equal(stack.stackName, "KanburiEventMcp");
    assert.equal(app.synth().stacks.length, 1);
    return Template.fromStack(stack);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const template = fixture();
const doc = template.toJSON();
const [revisionId] = Object.keys(template.findResources("AWS::Lambda::WebFunctionRevision"));
const { BuildConfig: build, ServiceConfig: service } = doc.Resources[revisionId].Properties;
const bucket = service.EnvironmentVariables.EVENT_BUCKET.Ref;
const secret = service.EnvironmentVariables.TOKEN_SECRET_ARN.Ref;
const log = service.TelemetryConfig.LoggingConfig.LogGroup.Ref;
const role = service.ExecutionRoleArn["Fn::GetAtt"][0];

test("isolated Node 24 MCP revision is pinned to versioned code and a bounded Tokyo endpoint", () => {
  for (const kind of ["WebFunction", "WebFunctionRevision", "WebFunctionEndpoint"])
    template.resourceCountIs("AWS::Lambda::" + kind, 1);
  assert.equal(build.RuntimeConfig.Runtime, "nodejs24.x");
  const copy = build.CodeConfig.S3Object.VersionId["Fn::GetAtt"][0];
  assert.equal(doc.Resources[copy].Type, "Custom::S3ObjectCopy");
  assert.notEqual(doc.Resources[copy].Properties.DestinationBucketName.Ref, bucket);
  assert.equal(service.TimeoutSeconds, 15);
  assert.equal(service.MaxConcurrencyPerEnvironment, 2);
  template.hasResourceProperties("AWS::Lambda::WebFunctionEndpoint", {
    AuthType: "ApplicationManaged", EndpointType: "HomeRegion",
    RevisionWeights: [{ RevisionId: { "Fn::GetAtt": [revisionId, "RevisionId"] }, Weight: 100 }],
    ScalingConfig: { MaxEnvironments: 2 }, ThrottleConfig: { RateLimit: 100 },
  });
  assert.deepEqual(Object.keys(doc.Outputs).sort(), ["CandidateBucket", "McpUrl", "RevisionId"]);
  assert.equal(doc.Outputs.McpUrl.Value["Fn::Join"][1].at(-1), "/mcp");
  assert.doesNotMatch(JSON.stringify(doc), /Fn::ImportValue/);
});

test("only an ARN reaches the app, no supplied secret or dynamic plaintext resolution", () => {
  template.resourceCountIs("AWS::SecretsManager::Secret", 1);
  assert.equal(doc.Resources[secret].Type, "AWS::SecretsManager::Secret");
  assert.deepEqual(doc.Resources[secret].Properties, { GenerateSecretString: {
    PasswordLength: 64, ExcludeCharacters: "ghijklmnopqrstuvwxyz", ExcludePunctuation: true,
    ExcludeUppercase: true, IncludeSpace: false, RequireEachIncludedType: false,
  } });
  assert.deepEqual(service.EnvironmentVariables, { EVENT_BUCKET: { Ref: bucket }, TOKEN_SECRET_ARN: { Ref: secret } });
  assert.doesNotMatch(JSON.stringify(doc), /resolve:secretsmanager|"SecretString":|SecretStringTemplate/);
  assert.doesNotMatch(JSON.stringify(doc.Outputs), new RegExp(secret));
});

test("candidate storage is retained, encrypted, TLS only and private", () => {
  const data = doc.Resources[bucket];
  assert.equal(data.Type, "AWS::S3::Bucket");
  assert.equal(data.DeletionPolicy, "Retain");
  assert.equal(data.UpdateReplacePolicy, "Retain");
  assert.equal(data.Properties.OwnershipControls.Rules[0].ObjectOwnership, "BucketOwnerEnforced");
  for (const resource of Object.values(template.findResources("AWS::S3::Bucket"))) {
    assert.deepEqual(resource.Properties.PublicAccessBlockConfiguration, {
      BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true,
    });
    const rules = resource.Properties.BucketEncryption.ServerSideEncryptionConfiguration;
    assert.equal(rules[0].ServerSideEncryptionByDefault.SSEAlgorithm, "AES256");
  }
  template.hasResourceProperties("AWS::S3::BucketPolicy", {
    Bucket: { Ref: bucket }, PolicyDocument: { Statement: [
      { Effect: "Deny", Action: "s3:*", Condition: { Bool: { "aws:SecureTransport": "false" } } },
    ] },
  });
});

test("intake role only appends to five paths, reads its token and writes its seven-day logs", () => {
  assert.equal(doc.Resources[log].Type, "AWS::Logs::LogGroup");
  assert.equal(doc.Resources[log].Properties.RetentionInDays, 7);
  const execution = doc.Resources[role].Properties;
  assert.deepEqual(execution.AssumeRolePolicyDocument.Statement, [{
    Action: "sts:AssumeRole", Effect: "Allow", Principal: { Service: "lambda.amazonaws.com" },
  }]);
  assert.equal(execution.ManagedPolicyArns, undefined);
  for (const policy of Object.values(template.findResources("AWS::IAM::Policy")))
    assert.ok(!policy.Properties.Roles?.some((r: { Ref: string }) => r.Ref === role));
  assert.equal(execution.Policies.length, 1);
  const paths = ["raw/grok-x", "raw/grok-web", "sources/candidates", "sources/issues", "test"];
  assert.deepEqual(execution.Policies[0].PolicyDocument.Statement, [
    { Effect: "Allow", Action: ["logs:CreateLogStream", "logs:PutLogEvents"], Resource: { "Fn::GetAtt": [log, "Arn"] } },
    { Effect: "Allow", Action: "secretsmanager:GetSecretValue", Resource: { Ref: secret } },
    { Effect: "Allow", Action: "s3:PutObject", Condition: { Null: { "s3:if-none-match": "false" } },
      Resource: paths.map(path => ({ "Fn::Join": ["", [{ "Fn::GetAtt": [bucket, "Arn"] }, "/events/" + path + "/*"]] })) },
  ]);
});

test("map processing is opt-in, unreserved and triggered only by the two receipt prefixes", () => {
  template.resourceCountIs("Custom::S3BucketNotifications", 0);
  assert.throws(() => fixture(true, ""), /eventOutputBucket/);
  assert.throws(() => fixture(true, "invalid/*"), /eventOutputBucket/);
  const enabled = fixture(true);
  enabled.hasResourceProperties("AWS::Lambda::Function", {
    Runtime: "nodejs24.x", ReservedConcurrentExecutions: Match.absent(), Handler: "index.handler",
    Environment: { Variables: { EVENT_BUCKET: {Ref:bucket}, EVENT_OUTPUT_BUCKET: "map-snapshots" } },
  });
  const [config] = Object.values(enabled.findResources("Custom::S3BucketNotifications"));
  const rules = config.Properties.NotificationConfiguration.LambdaFunctionConfigurations;
  assert.deepEqual(rules.map((rule: any) => [rule.Events, rule.Filter.Key.FilterRules]), [
    [["s3:ObjectCreated:*"], [{Name:"prefix", Value:"events/raw/grok-x/"}]],
    [["s3:ObjectCreated:*"], [{Name:"prefix", Value:"events/raw/grok-web/"}]],
  ]);
  const policies = Object.values(enabled.findResources("AWS::IAM::Policy"));
  const statements = policies.filter(p => p.Properties.Roles.some((r: {Ref:string}) => r.Ref.startsWith("MapEventsServiceRole")))
    .flatMap(p => p.Properties.PolicyDocument.Statement);
  const target = "arn:aws:s3:::map-snapshots";
  const key = "events/derived/map-events.json";
  const output = statements.filter(s => JSON.stringify(s.Resource).includes(target));
  assert.deepEqual(output, [
    {Action:"s3:ListBucket", Resource:target, Effect:"Allow", Condition:{StringEquals:{"s3:prefix":key}}},
    {Action:["s3:GetObject","s3:PutObject"], Resource:target+"/"+key, Effect:"Allow"},
  ]);
  assert.equal(statements.filter(s => s.Action.includes("s3:PutObject")).length, 1);
});
