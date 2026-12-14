import { strict as assert } from "node:assert";
import { test } from "node:test";
import { App } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { ToyamaPulseApiStack } from "./toyama-pulse-api-stack";

test("the team preview protects hosting and limits API reads to the synthetic version", () => {
  const template = Template.fromStack(new ToyamaPulseApiStack(new App(), "TestPreview", {
    emulator: false, preview: true, env: { region: "ap-northeast-1" },
  }));
  template.resourceCountIs("AWS::ApiGatewayV2::Route", 12);
  template.hasResourceProperties("AWS::Amplify::App", {
    BasicAuthConfig: { EnableBasicAuth: true, Username: "team" },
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
  assert.ok(env.TEAM_SECRET_ARN.Ref);
  assert.match(JSON.stringify(properties("AWS::Amplify::App").BasicAuthConfig.Password), /resolve:secretsmanager:/);
  const cors = properties("AWS::ApiGatewayV2::Api").CorsConfiguration;
  assert.deepEqual(cors.AllowOrigins, [env.ALLOWED_ORIGIN]);
  assert.match(JSON.stringify(env.ALLOWED_ORIGIN), /DefaultDomain/);
  assert.deepEqual(cors.AllowHeaders, ["authorization"]);
  const policies = properties("AWS::IAM::Policy").PolicyDocument.Statement;
  const s3 = policies.filter((entry: { Action: string | string[] }) => JSON.stringify(entry.Action).includes("s3:"));
  assert.deepEqual(s3.map((entry: { Action: string }) => entry.Action).sort(), ["s3:GetObject", "s3:ListBucket"]);
  assert.match(JSON.stringify(s3), /snapshots\/synthetic-v1\/\*/);
});
