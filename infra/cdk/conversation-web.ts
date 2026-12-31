import { join } from "node:path";
import { App, CfnOutput, Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import { AttributeType, BillingMode, Table } from "aws-cdk-lib/aws-dynamodb";
import { WebFunction, WebFunctionAuthType, WebFunctionCode, WebFunctionRuntime } from "aws-cdk-lib/aws-lambda";
import { PolicyStatement } from "aws-cdk-lib/aws-iam";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { conversationConfig, grantConversation } from "./conversation";
import { apiDistributionId, grantDistributionInvoke } from "./edge-auth";

export function conversationWebStack(app: App, env: NodeJS.ProcessEnv,
  asset = join(__dirname, "../../../dist/conversation-web")) {
  const config = conversationConfig(env, true);
  const { account, region, origin, client, pool, end, model, secret, publicEvent } = config;
  const table = env.TRIAL_TABLE;
  const analysis = env.STRANDS_ANALYSIS;
  if (analysis !== undefined && (publicEvent || analysis !== "fixed"))
    throw new Error("Strands is restricted to fixed private trials");
  const responsesModel = env.ASSIST_RESPONSES_MODEL;
  if (responsesModel !== undefined && (!publicEvent || responsesModel !== "gpt-6-luna"))
    throw new Error("ASSIST_RESPONSES_MODEL only supports gpt-6-luna on the public stack");
  if (!publicEvent && (!table || !/^ToyamaPulseConversation-Trial[A-Z0-9]+-[A-Za-z0-9]+$/.test(table))) {
    throw new Error("Use the existing ToyamaPulseConversation CounterTable");
  }
  if (publicEvent && table !== undefined) throw new Error("Public event uses dedicated counters");
  const stack = new Stack(app, publicEvent ? "ToyamaPulseEventConversationWeb" : "ToyamaPulseConversationWeb", {
    env: { account, region },
  });
  const distributionId = apiDistributionId(stack, publicEvent);
  const newCounter = (id: string, daily = false) => new Table(stack, id, {
    billingMode: BillingMode.PAY_PER_REQUEST,
    partitionKey: { name: "provider", type: AttributeType.STRING },
    removalPolicy: RemovalPolicy.DESTROY,
    ...(daily ? { timeToLiveAttribute: "expiresAt" } : {}),
  });
  const counters = publicEvent ? newCounter("Trial", true) : Table.fromTableName(stack, "SharedTrial", table!);
  const eventCounters = publicEvent ? newCounter("EventTrial") : undefined;
  const fn = new WebFunction(stack, "ConversationWeb", {
    runtime: WebFunctionRuntime.NODEJS_24_X,
    code: WebFunctionCode.fromAssetToManagedBucket(asset),
    logGroup: new LogGroup(stack, "Logs", {
      retention: RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY,
    }),
    timeout: Duration.seconds(19),
    maxConcurrencyPerEnvironment: 4,
    // The server checks Cognito access tokens or the explicitly enabled event window.
    defaultEndpointAuth: distributionId ? WebFunctionAuthType.IAM_AUTH : WebFunctionAuthType.APPLICATION_MANAGED,
    defaultEndpoint: { maxEnvironments: 2, rateLimit: 100 },
    environment: {
      WEB_ORIGIN: origin, CLIENT_ID: client, USER_POOL_ID: pool, TRIAL_TABLE: counters.tableName,
      ...(analysis && { STRANDS_ANALYSIS: analysis }),
      ...(responsesModel && { ASSIST_RESPONSES_MODEL: responsesModel }),
      ...(responsesModel && env.ASSIST_RESPONSES_ENABLED === "true" && { ASSIST_RESPONSES_ENABLED: "true" }),
      ...config.review, MODEL_ID: model, SECRET_ARN: secret,
      ...(eventCounters ? { PUBLIC_EVENT: "burikaigi2027", EVENT_TRIAL_TABLE: eventCounters.tableName } : { TRIAL_END_MS: end }),
    },
  });
  grantConversation(fn, counters.tableArn, config);
  if (eventCounters) {
    fn.addToRolePolicy(new PolicyStatement({
      actions: ["dynamodb:ConditionCheckItem"], resources: [counters.tableArn],
    }));
    fn.addToRolePolicy(new PolicyStatement({ actions: ["dynamodb:UpdateItem"], resources: [eventCounters.tableArn] }));
    new CfnOutput(stack, "EventCounterTable", { value: eventCounters.tableName });
    new CfnOutput(stack, "CounterTable", { value: counters.tableName });
  }
  if (distributionId) grantDistributionInvoke(fn, distributionId);
  new CfnOutput(stack, "ConversationOrigin", { value: "https://" + fn.endpoint.domainName });
  new CfnOutput(stack, "RevisionId", { value: fn.revisionId });
  return stack;
}

if (require.main === module) conversationWebStack(new App(), process.env);
