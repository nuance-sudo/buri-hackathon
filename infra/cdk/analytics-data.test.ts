import { test } from "node:test";
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { analyticsDataStack } from "./analytics-data";

test("real analytics provisions private bounded storage and queries without a second collector", () => {
  const template = Template.fromStack(analyticsDataStack(new App()));
  template.resourceCountIs("AWS::S3::Bucket", 1);
  template.resourceCountIs("AWS::Athena::WorkGroup", 1);
  for (const type of ["AWS::Lambda::Function", "AWS::Scheduler::Schedule", "AWS::IAM::Role"]) {
    template.resourceCountIs(type, 0);
  }
  template.hasResource("AWS::S3::Bucket", {
    DeletionPolicy: "Retain", UpdateReplacePolicy: "Retain",
    Properties: Match.objectLike({
      PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true,
        IgnorePublicAcls: true, RestrictPublicBuckets: true },
      VersioningConfiguration: { Status: "Enabled" },
      LifecycleConfiguration: { Rules: [Match.objectLike({ Prefix: "query-results/", ExpirationInDays: 7 })] },
    }),
  });
  template.hasResourceProperties("AWS::Athena::WorkGroup", {
    State: "ENABLED", RecursiveDeleteOption: false,
    WorkGroupConfiguration: Match.objectLike({ BytesScannedCutoffPerQuery: 100_000_000,
      EnforceWorkGroupConfiguration: false, EngineVersion: { SelectedEngineVersion: "Athena engine version 3" } }),
  });
});
