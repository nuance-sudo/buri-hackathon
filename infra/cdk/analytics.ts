import { readFileSync } from "node:fs";
import { join } from "node:path";
import { App, CfnOutput, Duration, Stack } from "aws-cdk-lib";
import { CfnWorkGroup } from "aws-cdk-lib/aws-athena";
import { PolicyStatement, Role, ServicePrincipal } from "aws-cdk-lib/aws-iam";
import { Code, Function, Runtime } from "aws-cdk-lib/aws-lambda";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { BlockPublicAccess, Bucket, BucketEncryption } from "aws-cdk-lib/aws-s3";
import { CfnSchedule } from "aws-cdk-lib/aws-scheduler";

// Separate CDK entry point. The API and preview apps never create the collector.
export function analyticsStack(app: App) {
  const stack = new Stack(app, "ToyamaPulseAnalytics");
  const bucket = new Bucket(stack, "Analytics", {
    blockPublicAccess: BlockPublicAccess.BLOCK_ALL, enforceSSL: true, encryption: BucketEncryption.S3_MANAGED,
    lifecycleRules: [{ prefix: "query-results/", expiration: Duration.days(7) }],
  });
  new CfnWorkGroup(stack, "Queries", {
    name: "toyama-pulse-analytics",
    workGroupConfiguration: {
      bytesScannedCutoffPerQuery: 100_000_000,
      resultConfiguration: { outputLocation: `s3://${bucket.bucketName}/query-results/` },
      engineVersion: { selectedEngineVersion: "Athena engine version 3" },
    },
  });

  const root = join(__dirname, "../../..");
  const catalog = JSON.parse(readFileSync(join(root, "data/reference/toyama_ai_camera_locations.json"), "utf8"));
  const cameras = catalog.cameras.map(({ location_id, supports_attributes }: {
    location_id: string; supports_attributes: boolean;
  }) => ({ location_id, supports_attributes }));
  const collector = new Function(stack, "CollectPassages", {
    runtime: Runtime.NODEJS_24_X, handler: "index.handler", code: Code.fromAsset(join(root, "dist/collector")),
    timeout: Duration.minutes(6), memorySize: 512, retryAttempts: 1, maxEventAge: Duration.minutes(30),
    logGroup: new LogGroup(stack, "CollectorLogs", { retention: RetentionDays.ONE_WEEK }),
    environment: { ANALYTICS_BUCKET: bucket.bucketName, CAMERAS: JSON.stringify(cameras) },
  });
  collector.addToRolePolicy(new PolicyStatement({
    actions: ["s3:ListBucket"], resources: [bucket.bucketArn],
    conditions: { StringLike: { "s3:prefix": "bronze/receipts/*" } },
  }));
  collector.addToRolePolicy(new PolicyStatement({
    actions: ["s3:GetObject", "s3:PutObject"],
    resources: [bucket.arnForObjects("bronze/originals/*"), bucket.arnForObjects("bronze/receipts/*")],
  }));
  const role = new Role(stack, "InvokeCollector", { assumedBy: new ServicePrincipal("scheduler.amazonaws.com") });
  collector.grantInvoke(role);
  const schedule = new CfnSchedule(stack, "Daily", {
    state: "DISABLED", scheduleExpression: "cron(30 3 * * ? *)", scheduleExpressionTimezone: "Asia/Tokyo",
    flexibleTimeWindow: { mode: "OFF" },
    target: {
      arn: collector.functionArn, roleArn: role.roleArn, input: '{"scheduledAt":"<aws.scheduler.scheduled-time>","retryLate":true}',
      retryPolicy: { maximumRetryAttempts: 1, maximumEventAgeInSeconds: 1800 },
    },
  });
  new CfnOutput(stack, "ScheduleName", { value: schedule.ref });
  new CfnOutput(stack, "BucketName", { value: bucket.bucketName });
  return stack;
}

if (require.main === module) analyticsStack(new App());
