import { App, CfnOutput, Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import { CfnWorkGroup } from "aws-cdk-lib/aws-athena";
import { BlockPublicAccess, Bucket, BucketEncryption } from "aws-cdk-lib/aws-s3";

/** Storage/query resources only. Existing daily jobs continue to own acquisition. */
export function analyticsDataStack(app: App) {
  const stack = new Stack(app, "ToyamaPulseRealAnalytics", { env: { region: "ap-northeast-1" } });
  const bucket = new Bucket(stack, "Data", {
    blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
    enforceSSL: true,
    encryption: BucketEncryption.S3_MANAGED,
    versioned: true,
    removalPolicy: RemovalPolicy.RETAIN,
    lifecycleRules: [{ prefix: "query-results/", expiration: Duration.days(7),
      noncurrentVersionExpiration: Duration.days(7) }],
  });
  const workgroup = new CfnWorkGroup(stack, "Queries", {
    name: "toyama-pulse-analytics",
    state: "ENABLED",
    recursiveDeleteOption: false,
    workGroupConfiguration: {
      bytesScannedCutoffPerQuery: 100_000_000,
      // CTAS pins external_location to each new version. Forcing the query output
      // at workgroup level would make Athena reject that CTAS.
      enforceWorkGroupConfiguration: false,
      engineVersion: { selectedEngineVersion: "Athena engine version 3" },
      resultConfiguration: {
        outputLocation: `s3://${bucket.bucketName}/query-results/`,
        encryptionConfiguration: { encryptionOption: "SSE_S3" },
      },
    },
  });
  workgroup.applyRemovalPolicy(RemovalPolicy.RETAIN);
  new CfnOutput(stack, "BucketName", { value: bucket.bucketName });
  new CfnOutput(stack, "WorkGroupName", { value: workgroup.name });
  return stack;
}

if (require.main === module) analyticsDataStack(new App());
