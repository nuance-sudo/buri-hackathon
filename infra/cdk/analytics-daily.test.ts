import assert from "node:assert/strict";
import { test } from "node:test";
import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { analyticsDailyStack } from "./analytics-daily";

const stack = analyticsDailyStack(new App());
const template = Template.fromStack(stack);
const json = template.toJSON();

function statements(): { Action: string | string[]; Resource: unknown }[] {
  return Object.values<any>(json.Resources)
    .filter((r) => r.Type === "AWS::IAM::Policy")
    .flatMap((r) => r.Properties.PolicyDocument.Statement);
}
const actions = (s: { Action: string | string[] }) => ([] as string[]).concat(s.Action);

test("daily stack only references existing storage and creates one function, one schedule, two roles", () => {
  for (const type of ["AWS::S3::Bucket", "AWS::Athena::WorkGroup", "AWS::Glue::Database"]) {
    template.resourceCountIs(type, 0);
  }
  template.resourceCountIs("AWS::Lambda::Function", 1);
  template.resourceCountIs("AWS::Scheduler::Schedule", 1);
  template.resourceCountIs("AWS::IAM::Role", 2);
  assert.deepEqual(Object.keys(json.Outputs).sort(), ["FunctionName", "ScheduleName"]);
  assert.equal(stack.stackName, "ToyamaPulseDailyAnalytics");
});

test("parameters are validated and the schedule is disabled by default", () => {
  template.hasParameter("ForecastBucket", { Type: "String" });
  template.hasParameter("AnalyticsBucket", { Type: "String" });
  for (const name of ["CodeSha256", "InputSha256"]) {
    template.hasParameter(name, { AllowedPattern: "^[0-9a-f]{64}$" });
  }
  template.hasParameter("Enabled", { AllowedValues: ["true", "false"], Default: "false" });
  template.hasResourceProperties("AWS::Scheduler::Schedule", {
    ScheduleExpression: "cron(10 9 * * ? *)", ScheduleExpressionTimezone: "Asia/Tokyo",
    EndDate: "2027-01-12T01:00:00.000Z", FlexibleTimeWindow: { Mode: "OFF" },
    State: { "Fn::If": Match.arrayWith(["ScheduleEnabled", "ENABLED", "DISABLED"]) },
    Target: Match.objectLike({
      Input: '{"scheduledAt":"<aws.scheduler.scheduled-time>"}',
      RetryPolicy: { MaximumRetryAttempts: 0 },
    }),
  });
});

test("lambda has the required runtime limits and no reserved concurrency", () => {
  template.hasResourceProperties("AWS::Lambda::Function", {
    Runtime: "nodejs24.x", Architectures: ["x86_64"], Handler: "index.handler",
    MemorySize: 2048, Timeout: 600, EphemeralStorage: { Size: 1024 },
    Environment: { Variables: Match.objectLike({ WORKGROUP: "toyama-pulse-analytics",
      FORECAST_BUCKET: Match.anyValue(), ANALYTICS_BUCKET: Match.anyValue(),
      ANALYTICS_ACCOUNT_ID: Match.anyValue(), INPUT_SHA256: Match.anyValue() }) },
  });
  const fn: any = Object.values<any>(json.Resources).find((r) => r.Type === "AWS::Lambda::Function");
  assert.equal(fn.Properties.ReservedConcurrentExecutions, undefined);
  assert.match(JSON.stringify(fn.Properties.Code), /daily-code\//);
  template.hasResourceProperties("AWS::Lambda::EventInvokeConfig", { MaximumRetryAttempts: 0 });
  template.hasResourceProperties("AWS::Logs::LogGroup", { RetentionInDays: 7 });
});

test("permissions are least privilege and never write the forecast or other data stack resources", () => {
  const all = statements();
  const text = JSON.stringify(all);
  assert.match(text, /forecast\/state\.zip/);
  assert.doesNotMatch(text, /"Action":"\*"|s3:\*|athena:\*|glue:\*|lambda:\*/);
  const puts = all.filter((s) => actions(s).includes("s3:PutObject"));
  assert.equal(puts.length, 1);
  const putText = JSON.stringify(puts);
  assert.doesNotMatch(putText, /forecast/i);
  for (const key of ["bronze/originals/*", "bronze/batches/daily_*", "silver/daily_*", "gold/daily_*",
    "gold-reference/daily_*", "snapshots/daily_*", "snapshots/current.json", "runs/daily_*", "query-results/daily_*"]) {
    assert.ok(putText.includes(key), key);
  }
  assert.equal((puts[0].Resource as unknown[]).length, 9);
  const forecastStmt = all.find((s) => JSON.stringify(s.Resource).includes("forecast/state.zip"))!;
  assert.deepEqual(actions(forecastStmt), ["s3:GetObject"]);
  const athena = all.find((s) => actions(s).includes("athena:StartQueryExecution"))!;
  assert.deepEqual(actions(athena).sort(), ["athena:GetQueryExecution", "athena:GetQueryResults",
    "athena:GetWorkGroup", "athena:StartQueryExecution", "athena:StopQueryExecution"]);
  assert.match(JSON.stringify(athena.Resource), /workgroup\/toyama-pulse-analytics/);
  const glue = all.find((s) => actions(s).includes("glue:CreateTable"))!;
  assert.ok(JSON.stringify(glue.Resource).includes("database/pulse_daily_*"));
  assert.ok(JSON.stringify(glue.Resource).includes("table/pulse_daily_*/*"));
  assert.ok(!JSON.stringify(glue.Resource).includes("database/*"));
  assert.ok(actions(glue).every((a) => a.startsWith("glue:")));
});

test("scheduler role may only invoke the daily function", () => {
  template.hasResourceProperties("AWS::IAM::Role", {
    AssumeRolePolicyDocument: Match.objectLike({ Statement: [Match.objectLike({
      Principal: { Service: "scheduler.amazonaws.com" } })] }),
  });
  const invoke = statements().filter((s) => actions(s).includes("lambda:InvokeFunction"));
  assert.equal(invoke.length, 1);
  assert.deepEqual(actions(invoke[0]), ["lambda:InvokeFunction"]);
});
