import { App, CfnCondition, CfnOutput, CfnParameter, Duration, Fn, RemovalPolicy, Size, Stack } from "aws-cdk-lib";
import { PolicyStatement, Role, ServicePrincipal } from "aws-cdk-lib/aws-iam";
import { Architecture, Code, Function, Runtime } from "aws-cdk-lib/aws-lambda";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { Bucket } from "aws-cdk-lib/aws-s3";
import { CfnSchedule } from "aws-cdk-lib/aws-scheduler";

const WORKGROUP = "toyama-pulse-analytics";
const HEX64 = "^[0-9a-f]{64}$";

/** Independent daily analytics job. It references existing buckets and creates no storage. */
export function analyticsDailyStack(app: App) {
  const stack = new Stack(app, "ToyamaPulseDailyAnalytics", { env: { region: "ap-northeast-1" } });
  const forecastName = new CfnParameter(stack, "ForecastBucket", { type: "String", allowedPattern: "^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$" }).valueAsString;
  const analyticsName = new CfnParameter(stack, "AnalyticsBucket", { type: "String", allowedPattern: "^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$" }).valueAsString;
  const codeSha = new CfnParameter(stack, "CodeSha256", { type: "String", allowedPattern: HEX64 }).valueAsString;
  const inputSha = new CfnParameter(stack, "InputSha256", { type: "String", allowedPattern: HEX64 }).valueAsString;
  const enabled = new CfnParameter(stack, "Enabled", {
    type: "String", allowedValues: ["true", "false"], default: "false",
  });
  const isEnabled = new CfnCondition(stack, "ScheduleEnabled", { expression: Fn.conditionEquals(enabled.valueAsString, "true") });

  const forecast = Bucket.fromBucketName(stack, "Forecast", forecastName);
  const analytics = Bucket.fromBucketName(stack, "Analytics", analyticsName);

  const logGroup = new LogGroup(stack, "DailyLogs", { retention: RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE });
  const execution = new Role(stack, "RunDaily", { assumedBy: new ServicePrincipal("lambda.amazonaws.com") });
  execution.addToPolicy(new PolicyStatement({
    actions: ["logs:CreateLogStream", "logs:PutLogEvents"], resources: [logGroup.logGroupArn],
  }));
  const fn = new Function(stack, "DailyAnalytics", {
    runtime: Runtime.NODEJS_24_X, architecture: Architecture.X86_64, handler: "index.handler",
    code: Code.fromBucket(analytics, `daily-code/${codeSha}.zip`),
    memorySize: 2048, timeout: Duration.seconds(600), ephemeralStorageSize: Size.mebibytes(1024),
    retryAttempts: 0, maxEventAge: Duration.minutes(30),
    logGroup, role: execution,
    environment: {
      FORECAST_BUCKET: forecastName, ANALYTICS_BUCKET: analyticsName,
      ANALYTICS_ACCOUNT_ID: stack.account, INPUT_SHA256: inputSha, WORKGROUP,
    },
  });

  const region = stack.region;
  const account = stack.account;
  fn.addToRolePolicy(new PolicyStatement({
    actions: ["s3:GetObject"], resources: [forecast.arnForObjects("forecast/state.zip")],
  }));
  fn.addToRolePolicy(new PolicyStatement({
    actions: ["s3:ListBucket", "s3:GetBucketLocation", "s3:GetBucketPublicAccessBlock"],
    resources: [analytics.bucketArn],
  }));
  fn.addToRolePolicy(new PolicyStatement({
    actions: ["s3:GetObject"],
    resources: [
      analytics.arnForObjects(`daily-input/${inputSha}.json`),
      ...["bronze/*", "silver/daily_*", "gold/daily_*", "gold-reference/daily_*", "snapshots/*", "runs/*", "query-results/daily_*"]
        .map((prefix) => analytics.arnForObjects(prefix)),
    ],
  }));
  fn.addToRolePolicy(new PolicyStatement({
    actions: ["s3:PutObject"],
    resources: [
      "bronze/originals/*", "bronze/batches/daily_*", "silver/daily_*", "gold/daily_*",
      "gold-reference/daily_*", "snapshots/daily_*", "snapshots/current.json", "runs/daily_*",
      "query-results/daily_*",
    ].map((key) => analytics.arnForObjects(key)),
  }));
  fn.addToRolePolicy(new PolicyStatement({
    actions: ["athena:GetWorkGroup", "athena:StartQueryExecution", "athena:GetQueryExecution",
      "athena:GetQueryResults", "athena:StopQueryExecution"],
    resources: [`arn:${stack.partition}:athena:${region}:${account}:workgroup/${WORKGROUP}`],
  }));
  const glue = `arn:${stack.partition}:glue:${region}:${account}`;
  fn.addToRolePolicy(new PolicyStatement({
    actions: ["glue:CreateDatabase", "glue:GetDatabase", "glue:CreateTable", "glue:GetTable", "glue:GetPartitions"],
    resources: [`${glue}:catalog`, `${glue}:database/pulse_daily_*`, `${glue}:table/pulse_daily_*/*`],
  }));

  const role = new Role(stack, "InvokeDaily", { assumedBy: new ServicePrincipal("scheduler.amazonaws.com", { conditions: {
    StringEquals: { "aws:SourceAccount": account, "aws:SourceArn": `arn:${stack.partition}:scheduler:${region}:${account}:schedule-group/default` },
  } }) });
  role.addToPolicy(new PolicyStatement({ actions: ["lambda:InvokeFunction"], resources: [fn.functionArn] }));
  const schedule = new CfnSchedule(stack, "Daily", {
    state: Fn.conditionIf(isEnabled.logicalId, "ENABLED", "DISABLED").toString(),
    scheduleExpression: "cron(10 9 * * ? *)", scheduleExpressionTimezone: "Asia/Tokyo",
    endDate: "2027-01-12T01:00:00.000Z",
    flexibleTimeWindow: { mode: "OFF" },
    target: {
      arn: fn.functionArn, roleArn: role.roleArn,
      input: '{"scheduledAt":"<aws.scheduler.scheduled-time>"}',
      retryPolicy: { maximumRetryAttempts: 0 },
    },
  });
  schedule.node.addDependency(role);
  new CfnOutput(stack, "FunctionName", { value: fn.functionName });
  new CfnOutput(stack, "ScheduleName", { value: schedule.ref });
  return stack;
}

if (require.main === module) analyticsDailyStack(new App());
