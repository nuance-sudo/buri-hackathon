import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { App } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { ToyamaPulseApiStack } from "./toyama-pulse-api-stack";

function testAssets(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "toyama-preview-cdk-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const variant of ["lambda", "lambda-toyama"]) {
    const directory = join(root, variant, "code");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "index.js"), `exports.variant = "${variant}";\n`);
  }
  return root;
}

function previewTemplate(assetRoot: string, toyamaSha256?: string) {
  return Template.fromStack(new ToyamaPulseApiStack(new App(), "TestPreview", {
    emulator: false, preview: true, env: { region: "ap-northeast-1" }, assetRoot, toyamaSha256,
  }));
}

test("the team preview requires Cognito on every API route and limits API reads to the synthetic version", (t) => {
  const template = previewTemplate(testAssets(t));
  template.resourceCountIs("AWS::ApiGatewayV2::Route", 12);
  template.hasResourceProperties("AWS::Amplify::App", {
    BasicAuthConfig: { EnableBasicAuth: false },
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

  template.resourceCountIs("AWS::ApiGatewayV2::Route", 13);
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
