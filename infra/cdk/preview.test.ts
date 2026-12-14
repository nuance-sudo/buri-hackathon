import { strict as assert } from "node:assert";
import { test } from "node:test";
import { App } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { ToyamaPulseApiStack } from "./toyama-pulse-api-stack";

test("the team preview requires Cognito on every API route and limits API reads to the synthetic version", () => {
  const template = Template.fromStack(new ToyamaPulseApiStack(new App(), "TestPreview", {
    emulator: false, preview: true, env: { region: "ap-northeast-1" },
  }));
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
