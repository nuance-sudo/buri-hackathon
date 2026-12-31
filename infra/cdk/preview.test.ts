import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { ToyamaPulseApiStack } from "./toyama-pulse-api-stack";

function directApp() {
  return new App({ context: { apiDistributionId: "direct" } });
}

function testAssets(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "toyama-preview-cdk-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const variant of ["lambda", "lambda-toyama", "map-web"]) {
    const directory = join(root, variant, "code");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "index.js"), `exports.variant = "${variant}";\n`);
  }
  return root;
}

function previewTemplate(assetRoot: string, toyamaSha256?: string, dailyBucket?: string) {
  return Template.fromStack(new ToyamaPulseApiStack(new App(), "TestPreview", {
    emulator: false, preview: true, env: { region: "ap-northeast-1" }, assetRoot, toyamaSha256, dailyBucket,
  }));
}

test("the team preview requires Cognito on every API route and limits API reads to the synthetic version", (t) => {
  const template = previewTemplate(testAssets(t));
  template.resourceCountIs("AWS::ApiGatewayV2::Route", 12);
  template.hasResourceProperties("AWS::Amplify::App", {
    BasicAuthConfig: { EnableBasicAuth: false },
    CustomHeaders: Match.stringLikeRegexp("Cross-Origin-Opener-Policy.*same-origin.*Cross-Origin-Embedder-Policy.*require-corp"),
  });
  template.hasResourceProperties("AWS::Amplify::Branch", {
    EnableAutoBuild: false, EnablePullRequestPreview: false,
  });
  template.hasResourceProperties("AWS::S3::Bucket", {
    PublicAccessBlockConfiguration: {
      BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true,
    },
  });
  const properties = (type: string) => {
    const resources = Object.values(template.findResources(type));
    assert.equal(resources.length, 1);
    return resources[0].Properties;
  };
  const fn = properties("AWS::Lambda::Function");
  const env = fn.Environment.Variables;
  assert.equal(fn.Runtime, "nodejs24.x");
  assert.equal(env.SNAPSHOT_VERSION, "synthetic-v1");
  template.resourceCountIs("AWS::SecretsManager::Secret", 0);
  assert.equal(env.TEAM_SECRET_ARN, undefined);
  template.hasResourceProperties("AWS::Cognito::UserPool", {
    AdminCreateUserConfig: { AllowAdminCreateUserOnly: true }, UserPoolTier: "LITE",
  });
  template.hasResourceProperties("AWS::Cognito::UserPoolDomain", { ManagedLoginVersion: 1 });
  template.resourceCountIs("AWS::Cognito::ManagedLoginBranding", 0);
  const client = properties("AWS::Cognito::UserPoolClient");
  assert.equal(client.GenerateSecret, false);
  assert.deepEqual(client.AllowedOAuthFlows, ["code"]);
  assert.equal(client.CallbackURLs.length, 1);
  assert.deepEqual(client.LogoutURLs, client.CallbackURLs);
  assert.match(JSON.stringify(client.CallbackURLs), /DefaultDomain/);
  const jwt = properties("AWS::ApiGatewayV2::Authorizer");
  assert.equal(jwt.AuthorizerType, "JWT");
  assert.deepEqual(jwt.JwtConfiguration.Audience, [env.PREVIEW_CLIENT_ID]);
  assert.match(JSON.stringify(jwt.JwtConfiguration.Issuer), /cognito-idp/);
  for (const route of Object.values(template.findResources("AWS::ApiGatewayV2::Route"))) {
    assert.equal(route.Properties.AuthorizationType, "JWT");
    assert.ok(route.Properties.AuthorizerId.Ref);
    assert.deepEqual(route.Properties.AuthorizationScopes, [client.AllowedOAuthScopes[1]]);
    assert.match(JSON.stringify(route.Properties.AuthorizationScopes), /\/read/);
  }
  const cors = properties("AWS::ApiGatewayV2::Api").CorsConfiguration;
  assert.deepEqual(cors.AllowOrigins, [env.ALLOWED_ORIGIN]);
  assert.match(JSON.stringify(env.ALLOWED_ORIGIN), /DefaultDomain/);
  assert.deepEqual(cors.AllowHeaders, ["authorization"]);
  const policies = properties("AWS::IAM::Policy").PolicyDocument.Statement;
  const s3 = policies.filter((entry: { Action: string | string[] }) => JSON.stringify(entry.Action).includes("s3:"));
  assert.deepEqual(s3.map((entry: { Action: string }) => entry.Action).sort(), ["s3:GetObject", "s3:ListBucket"]);
  assert.match(JSON.stringify(s3), /snapshots\/synthetic-v1\/\*/);
});

test("the observed-data preview preserves existing resources and grants only the selected archive", (t) => {
  const assets = testAssets(t);
  const sha256 = "0123456789abcdef".repeat(4);
  const version = "toyama-0123456789abcdef";
  const template = previewTemplate(assets, sha256);
  const synthetic = previewTemplate(assets);

  for (const type of ["AWS::S3::Bucket", "AWS::Cognito::UserPool", "AWS::Cognito::UserPoolClient",
    "AWS::Amplify::App", "AWS::Amplify::Branch", "AWS::ApiGatewayV2::Api", "AWS::Lambda::Function"]) {
    assert.deepEqual(Object.keys(template.findResources(type)), Object.keys(synthetic.findResources(type)));
  }

  const [lambda] = Object.values(template.findResources("AWS::Lambda::Function"));
  const [syntheticLambda] = Object.values(synthetic.findResources("AWS::Lambda::Function"));
  assert.notDeepEqual(lambda.Properties.Code, syntheticLambda.Properties.Code);
  template.hasResourceProperties("AWS::Lambda::Function", {
    MemorySize: 1024,
    Architectures: ["x86_64"],
    Environment: { Variables: { SNAPSHOT_VERSION: version, TOYAMA_SHA256: sha256 } },
  });
  template.hasOutput("SnapshotVersion", { Value: version });

  const [policy] = Object.values(template.findResources("AWS::IAM::Policy"));
  const [bucket] = Object.keys(template.findResources("AWS::S3::Bucket"));
  assert.deepEqual(policy.Properties.PolicyDocument.Statement, [{
    Action: "s3:GetObject",
    Effect: "Allow",
    Resource: { "Fn::Join": ["", [{ "Fn::GetAtt": [bucket, "Arn"] }, `/snapshots/${version}/preview.zip`]] },
  }]);

  template.resourceCountIs("AWS::ApiGatewayV2::Route", 14);
  template.hasResourceProperties("AWS::ApiGatewayV2::Route", { RouteKey: "GET /map-bootstrap", AuthorizationType: "JWT" });
  template.hasResourceProperties("AWS::ApiGatewayV2::Route", { RouteKey: "GET /forecast", AuthorizationType: "JWT" });
  const knownRoutes = synthetic.findResources("AWS::ApiGatewayV2::Route");
  const routes = template.findResources("AWS::ApiGatewayV2::Route");
  for (const [id, original] of Object.entries(knownRoutes)) assert.deepEqual(routes[id], original);
  for (const route of Object.values(routes)) {
    assert.equal(route.Properties.AuthorizationType, "JWT");
    assert.ok(route.Properties.AuthorizerId.Ref);
    assert.match(JSON.stringify(route.Properties.AuthorizationScopes), /\/read/);
  }
});

test("the observed-data preview requires preview mode and a lowercase SHA-256", (t) => {
  const assets = testAssets(t);
  for (const invalid of ["", "a".repeat(63), "A".repeat(64), "a".repeat(64) + "\n"]) {
    assert.throws(() => previewTemplate(assets, invalid), /toyamaSha256/);
  }
  assert.throws(() => new ToyamaPulseApiStack(new App(), "WrongMode", {
    emulator: true, assetRoot: assets, toyamaSha256: "a".repeat(64),
  }), /toyamaSha256/);
});

test("dailyBucket adds an isolated refresh function and schedule only when requested", (t) => {
  const assets = testAssets(t);
  const sha256 = "0123456789abcdef".repeat(4);
  const version = `toyama-${sha256.slice(0, 16)}`;
  const base = previewTemplate(assets, sha256);
  base.resourceCountIs("AWS::Lambda::Function", 1);
  base.resourceCountIs("AWS::Scheduler::Schedule", 0);
  assert.deepEqual(base.findOutputs("RefreshFunctionName"), {});

  const template = previewTemplate(assets, sha256, "source-daily-bucket");
  template.resourceCountIs("AWS::Lambda::Function", 2);
  template.hasResourceProperties("AWS::Lambda::Function", {
    Handler: "refresh.handler", Runtime: "nodejs24.x", Architectures: ["x86_64"],
    MemorySize: 2048, Timeout: 180,
    Environment: { Variables: {
      DAILY_BUCKET: "source-daily-bucket", DAILY_KEY: "daily/preview.zip", TOYAMA_SHA256: sha256,
      SNAPSHOT_BUCKET: Match.anyValue(),
    } },
  });
  template.hasResourceProperties("AWS::Lambda::Function", {
    Handler: "index.handler", Environment: { Variables: { DAILY_KEY: "daily/preview.zip" } },
  });
  template.resourceCountIs("AWS::Logs::LogGroup", 2);
  template.hasResourceProperties("AWS::Logs::LogGroup", { RetentionInDays: 7 });

  const functions = template.findResources("AWS::Lambda::Function");
  const roles = Object.values(functions).map((fn) => JSON.stringify(fn.Properties.Role));
  assert.equal(new Set(roles).size, 2);
  const refresh = Object.values(functions).find((fn) => fn.Properties.Handler === "refresh.handler")!;
  assert.equal(Object.values(functions).filter((fn) => fn.Properties.Environment.Variables.DAILY_BUCKET).length, 1);
  assert.equal(refresh.Properties.Environment.Variables.TOYAMA_SHA256, sha256);

  const statements = Object.values(template.findResources("AWS::IAM::Policy"))
    .flatMap((policy) => policy.Properties.PolicyDocument.Statement);
  const text = JSON.stringify(statements);
  assert.match(text, /source-daily-bucket\/forecast\/state\.zip/);
  assert.match(text, new RegExp(`snapshots/${version}/preview\\.zip`));
  assert.match(text, /s3:GetObject.*s3:PutObject|"s3:GetObject","s3:PutObject"/);
  assert.equal(text.match(/daily\/preview\.zip/g)?.length, 2);
  assert.doesNotMatch(text, /"s3:(ListBucket|\*)"/);

  template.hasResourceProperties("AWS::Scheduler::Schedule", {
    ScheduleExpression: "cron(40 8 * * ? *)",
    ScheduleExpressionTimezone: "Asia/Tokyo",
    EndDate: "2027-01-12T01:00:00.000Z",
    FlexibleTimeWindow: { Mode: "OFF" },
    Target: {
      Arn: Match.anyValue(), RoleArn: Match.anyValue(),
      RetryPolicy: { MaximumRetryAttempts: 1, MaximumEventAgeInSeconds: 3600 },
    },
  });
  template.hasResourceProperties("AWS::IAM::Role", {
    AssumeRolePolicyDocument: { Statement: [Match.objectLike({
      Principal: { Service: "scheduler.amazonaws.com" },
    })] },
  });
  assert.ok(template.findOutputs("RefreshFunctionName").RefreshFunctionName);
});

test("dailyBucket requires preview mode, a fixed archive and a valid bucket name", (t) => {
  const assets = testAssets(t);
  const sha256 = "a".repeat(64);
  assert.throws(() => previewTemplate(assets, undefined, "source-daily-bucket"), /dailyBucket/);
  for (const invalid of ["", "UPPER", "a..b", "ab", "-bad", "192.168.0.1"]) {
    assert.throws(() => previewTemplate(assets, sha256, invalid), /dailyBucket/);
  }
  assert.throws(() => new ToyamaPulseApiStack(new App(), "NoPreview", {
    emulator: false, assetRoot: assets, toyamaSha256: sha256, dailyBucket: "source-daily-bucket",
  }), /toyamaSha256|dailyBucket/);
});

test("the public site uses verified email and the application-managed Web endpoint", t => {
  const props = { emulator: false, preview: true, publicSite: true, assetRoot: testAssets(t) };
  assert.throws(() => new ToyamaPulseApiStack(directApp(), "Missing", props), /fixed archive/);
  assert.throws(() => new ToyamaPulseApiStack(new App(), "Public", { ...props, toyamaSha256: "a".repeat(64) }),
    /require apiDistributionId/);
  const template = Template.fromStack(new ToyamaPulseApiStack(directApp(), "Public", {
    ...props, toyamaSha256: "a".repeat(64),
  }));
  template.hasResourceProperties("AWS::Cognito::UserPool", {
    AdminCreateUserConfig: { AllowAdminCreateUserOnly: false },
    UsernameAttributes: ["email"], AutoVerifiedAttributes: ["email"], UserPoolTier: "ESSENTIALS",
    VerificationMessageTemplate: { EmailSubject: "【勘ぶり。】確認コード" },
  });
  template.hasResourceProperties("AWS::Cognito::UserPoolDomain", { ManagedLoginVersion: 2 });
  template.hasResourceProperties("AWS::Cognito::ManagedLoginBranding", {
    Assets: [{ Category: "FORM_LOGO", ColorMode: "LIGHT", Extension: "PNG" }],
    Settings: { components: { form: { logo: { enabled: true } } } },
  });
  template.resourceCountIs("AWS::ApiGatewayV2::Api", 0);
  template.resourceCountIs("AWS::Lambda::WebFunction", 1);
  template.resourceCountIs("AWS::Lambda::ResourcePolicy", 0);
  template.hasResourceProperties("AWS::Lambda::WebFunctionEndpoint", {
    AuthType: "ApplicationManaged", ScalingConfig: { MaxEnvironments: 2 }, ThrottleConfig: { RateLimit: 100 },
  });
  template.hasResourceProperties("AWS::Lambda::WebFunctionRevision", {
    ServiceConfig: { MaxConcurrencyPerEnvironment: 4, EnvironmentVariables: {
      USER_POOL_ID: Match.anyValue(), PREVIEW_CLIENT_ID: Match.anyValue(), ALLOWED_ORIGIN: Match.anyValue(),
      PUBLIC_EVENT: "burikaigi2027", DAILY_KEY: Match.absent(),
    } },
  });
  assert.ok(template.findOutputs("ApiEndpoint").ApiEndpoint);
  const [branding] = Object.values(template.findResources("AWS::Cognito::ManagedLoginBranding"));
  const logo = Buffer.from(branding.Properties.Assets[0].Bytes, "base64");
  // Cognito accepts form logos with aspect ratios from 1:1 to 4:1.
  const ratio = logo.readUInt32BE(16) / logo.readUInt32BE(20);
  assert.ok(ratio >= 1 && ratio <= 4);
});

test("the public map endpoint grants only the configured CloudFront distribution access", t => {
  const props = {
    emulator: false, preview: true, publicSite: true, assetRoot: testAssets(t),
    toyamaSha256: "a".repeat(64), env: { region: "ap-northeast-1", account: "123456789012" },
  };
  const edgeApp = () => new App({ context: { apiDistributionId: "E123456789ABC" } });
  assert.throws(() => new ToyamaPulseApiStack(edgeApp(), "Preview", { ...props, publicSite: false }),
    /apiDistributionId requires a public stack/);
  const template = Template.fromStack(new ToyamaPulseApiStack(edgeApp(), "Public", props));
  template.hasResourceProperties("AWS::Lambda::WebFunctionEndpoint", {
    AuthType: "IamAuth", ScalingConfig: { MaxEnvironments: 2 }, ThrottleConfig: { RateLimit: 100 },
  });
  const [endpoint] = Object.keys(template.findResources("AWS::Lambda::WebFunctionEndpoint"));
  const [policy] = Object.values(template.findResources("AWS::Lambda::ResourcePolicy"));
  assert.deepEqual(policy.Properties.PolicyDocument.Statement, [{
    Sid: "0", Effect: "Allow", Principal: { Service: "cloudfront.amazonaws.com" },
    Action: "lambda:InvokeWebFunctionEndpoint", Resource: { "Fn::GetAtt": [endpoint, "EndpointArn"] },
    Condition: { StringEquals: { "aws:SourceArn": {
      "Fn::Join": ["", ["arn:", { Ref: "AWS::Partition" }, ":cloudfront::123456789012:distribution/E123456789ABC"]],
    } } },
  }]);
});

test("the API distribution context rejects malformed or wildcard identifiers", t => {
  const props = {
    emulator: false, preview: true, publicSite: true, assetRoot: testAssets(t), toyamaSha256: "a".repeat(64),
  };
  for (const apiDistributionId of ["", "E12345678", "E12345678901234567890", "E123456789*", "e123456789", 123]) {
    const app = new App({ context: { apiDistributionId } });
    assert.throws(() => new ToyamaPulseApiStack(app, "Public", props), /Invalid apiDistributionId/);
  }
});

test("the public Web Function only reads the fixed and daily ZIPs and keeps the isolated refresh", t => {
  const props = { emulator: false, preview: true, publicSite: true, assetRoot: testAssets(t), toyamaSha256: "a".repeat(64) };
  const template = Template.fromStack(new ToyamaPulseApiStack(directApp(), "PublicDaily", {
    ...props, dailyBucket: "source-daily-bucket",
  }));
  assert.throws(() => new ToyamaPulseApiStack(directApp(), "PublicBadBucket", { ...props, dailyBucket: "UPPER" }), /dailyBucket/);
  template.hasResourceProperties("AWS::Lambda::WebFunctionRevision", {
    ServiceConfig: { EnvironmentVariables: {
      DAILY_BUCKET: Match.absent(), DAILY_KEY: "daily/preview.zip", PUBLIC_EVENT: "burikaigi2027",
    } },
  });
  const policies = template.findResources("AWS::IAM::Policy");
  const reader = Object.entries(policies).find(([name]) => name.startsWith("PublicMapServiceRoleDefaultPolicy"))![1];
  const statements = reader.Properties.PolicyDocument.Statement;
  assert.equal(statements.length, 1);
  assert.equal(statements[0].Action, "s3:GetObject");
  assert.deepEqual(statements[0].Resource.map((arn: any) => arn["Fn::Join"][1][1]).sort(),
    ["/daily/preview.zip", "/snapshots/toyama-aaaaaaaaaaaaaaaa/preview.zip"]);
  template.hasResourceProperties("AWS::Lambda::Function", {
    Handler: "refresh.handler", Environment: { Variables: { DAILY_BUCKET: "source-daily-bucket" } },
  });
  template.hasResourceProperties("AWS::Scheduler::Schedule", {
    ScheduleExpression: "cron(40 8 * * ? *)", ScheduleExpressionTimezone: "Asia/Tokyo", State: "ENABLED",
  });
  assert.ok(template.findOutputs("RefreshFunctionName").RefreshFunctionName);
});

test("authenticated preview and public maps can opt into the derived event file", t => {
  const props = {emulator:false, preview:true, assetRoot:testAssets(t), toyamaSha256:"a".repeat(64),
    env:{region:"ap-northeast-1"}, eventBucket:"private-event-candidates"};
  const stack = (extra = {}) => new ToyamaPulseApiStack(new App(), "AreaPreview", {...props,...extra});
  for (const overrides of [{preview:false,toyamaSha256:undefined},{toyamaSha256:undefined},{eventBucket:"invalid/*"}])
    assert.throws(()=>stack(overrides), /eventBucket/);
  assert.throws(() => stack({publicSite:true}), /eventBucket/);
  const live = Template.fromStack(new ToyamaPulseApiStack(
    new App({ context: { apiDistributionId: "E123456789ABC" } }), "AreaPublic", {...props, publicSite:true, eventBucket:undefined, eventAreas:true}));
  const snapshot = live.toJSON().Outputs.SnapshotBucketName.Value.Ref;
  live.hasResourceProperties("AWS::Lambda::WebFunctionRevision", {
    ServiceConfig: {EnvironmentVariables: {EVENT_BUCKET:{Ref:snapshot}, SNAPSHOT_BUCKET:{Ref:snapshot}}},
  });
  live.hasResourceProperties("AWS::IAM::Policy", {PolicyDocument:{Statement:Match.arrayWith([
    {Action:"s3:GetObject", Effect:"Allow", Resource:{"Fn::Join":["",[
      {"Fn::GetAtt":[snapshot,"Arn"]},"/events/derived/map-events.json"]] }},
  ])}});
  assert.doesNotMatch(JSON.stringify(live.toJSON()), /events\/raw|private-event-candidates/);
  const template = Template.fromStack(stack());
  template.hasResourceProperties("AWS::ApiGatewayV2::Route", {RouteKey:"GET /event-areas", AuthorizationType:"JWT"});
  template.hasResourceProperties("AWS::IAM::Policy", {PolicyDocument:{Statement:Match.arrayWith([
    {Action:"s3:GetObject", Effect:"Allow", Resource:"arn:aws:s3:::private-event-candidates/events/derived/map-events.json"},
  ])}});
  assert.doesNotMatch(JSON.stringify(template.toJSON()), /events\/raw/);
});
