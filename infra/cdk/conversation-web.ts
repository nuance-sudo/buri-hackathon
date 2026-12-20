import { join } from "node:path";
import { App, CfnOutput, Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import { Table } from "aws-cdk-lib/aws-dynamodb";
import { WebFunction, WebFunctionAuthType, WebFunctionCode, WebFunctionRuntime } from "aws-cdk-lib/aws-lambda";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { conversationConfig, grantConversation } from "./conversation";

export function conversationWebStack(app: App, env: NodeJS.ProcessEnv,
  asset = join(__dirname, "../../../dist/conversation-web")) {
  const config = conversationConfig(env);
  const { account, region, origin, client, pool, end, model, secret } = config;
  const table = env.TRIAL_TABLE;
  if (!table || !/^ToyamaPulseConversation-Trial[A-Z0-9]+-[A-Za-z0-9]+$/.test(table)) {
    throw new Error("Use the existing ToyamaPulseConversation CounterTable");
  }
  const stack = new Stack(app, "ToyamaPulseConversationWeb", { env: { account, region } });
  const counters = Table.fromTableName(stack, "SharedTrial", table);
  const fn = new WebFunction(stack, "ConversationWeb", {
    runtime: WebFunctionRuntime.NODEJS_24_X,
    code: WebFunctionCode.fromAssetToManagedBucket(asset),
    logGroup: new LogGroup(stack, "Logs", {
      retention: RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY,
    }),
    timeout: Duration.seconds(19),
    maxConcurrencyPerEnvironment: 4,
    // Browser preflight is unsigned. The server verifies Cognito access tokens before any model call.
    defaultEndpointAuth: WebFunctionAuthType.APPLICATION_MANAGED,
    defaultEndpoint: { maxEnvironments: 2, rateLimit: 100 },
    environment: {
      WEB_ORIGIN: origin, CLIENT_ID: client, USER_POOL_ID: pool, TRIAL_TABLE: counters.tableName,
      TRIAL_END_MS: end, MODEL_ID: model, SECRET_ARN: secret,
    },
  });
  grantConversation(fn, counters.tableArn, config);
  new CfnOutput(stack, "ConversationOrigin", { value: "https://" + fn.endpoint.domainName });
  new CfnOutput(stack, "RevisionId", { value: fn.revisionId });
  return stack;
}

if (require.main === module) conversationWebStack(new App(), process.env);
