import { join } from "node:path";
import { App, CfnOutput, Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import { CfnStage, CorsHttpMethod, HttpApi, HttpMethod } from "aws-cdk-lib/aws-apigatewayv2";
import { HttpJwtAuthorizer } from "aws-cdk-lib/aws-apigatewayv2-authorizers";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import { AttributeType, BillingMode, Table } from "aws-cdk-lib/aws-dynamodb";
import { PolicyStatement } from "aws-cdk-lib/aws-iam";
import { Code, Function, Runtime } from "aws-cdk-lib/aws-lambda";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";

const region = "ap-northeast-1";

export function conversationConfig(env: NodeJS.ProcessEnv, allowPublicEvent = false) {
  const { WEB_ORIGIN: origin, VITE_COGNITO_POOL_ID: pool, VITE_COGNITO_CLIENT_ID: client,
    OPENAI_SECRET_ARN: secret, TRIAL_END_MS: end, CDK_DEFAULT_ACCOUNT: account } = env;
  const publicEvent = allowPublicEvent && env.PUBLIC_EVENT === "burikaigi2027";
  if (env.PUBLIC_EVENT !== undefined && !publicEvent) throw new Error("Invalid public event mode");
  const validEnd = !!end && /^\d{13}$/.test(end) && Number(end) > Date.now() && Number(end) <= Date.now() + 86_400_000;
  if (!account || !/^\d{12}$/.test(account) || !secret ||
      !new RegExp("^arn:aws:secretsmanager:ap-northeast-1:" + account + ":secret:[\\w/+=.@-]+$").test(secret) ||
      !origin || !/^https:\/\/preview\.[a-z0-9]+\.amplifyapp\.com$/.test(origin) ||
      !pool || !/^ap-northeast-1_[A-Za-z0-9]+$/.test(pool) || !client || !/^[a-z0-9]+$/.test(client) ||
      (!publicEvent && !validEnd)) {
    throw new Error("Check preview, trial window, Tokyo secret and approved model");
  }
  const threshold = env.CONVERSATION_REVIEW_THRESHOLD;
  if (threshold !== undefined && !/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(threshold))
    throw new Error("Invalid conversation review threshold");
  const review: Record<string, string> = threshold === undefined ? {} : { CONVERSATION_REVIEW_THRESHOLD: threshold };
  const model = "jp.amazon.nova-2-lite-v1:0";
  return { account, region, origin, pool, client, secret, end: end ?? "", model, publicEvent, review };
}

export function grantConversation(fn: Pick<Function, "addToRolePolicy">, tableArn: string,
  { secret, account, model }: ReturnType<typeof conversationConfig>) {
  fn.addToRolePolicy(new PolicyStatement({ actions: ["secretsmanager:GetSecretValue"], resources: [secret] }));
  fn.addToRolePolicy(new PolicyStatement({ actions: ["dynamodb:UpdateItem"], resources: [tableArn] }));
  const resources = [
    `arn:aws:bedrock:${region}:${account}:inference-profile/${model}`,
    ...[region, "ap-northeast-3"].map(r => `arn:aws:bedrock:${r}::foundation-model/${model.slice(3)}`),
  ];
  fn.addToRolePolicy(new PolicyStatement({ actions: ["bedrock:InvokeModel"], resources }));
}

export function conversationStack(app: App, env: NodeJS.ProcessEnv, asset = join(__dirname, "../../../dist/conversation-lambda")) {
  const config = conversationConfig(env);
  const { account, origin, pool, client, secret, end, model } = config;
  const stack = new Stack(app, "ToyamaPulseConversation", { env: { account, region } });
  const counters = new Table(stack, "Trial", {
    billingMode: BillingMode.PAY_PER_REQUEST, partitionKey: { name: "provider", type: AttributeType.STRING },
    removalPolicy: RemovalPolicy.DESTROY,
  });
  const logGroup = new LogGroup(stack, "Logs", {
    retention: RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY,
  });
  const fn = new Function(stack, "Conversation", {
    runtime: Runtime.NODEJS_24_X, handler: "index.handler", logGroup, code: Code.fromAsset(asset),
    timeout: Duration.seconds(19), memorySize: 512,
    environment: { CLIENT_ID: client, WEB_ORIGIN: origin, TRIAL_TABLE: counters.tableName, TRIAL_END_MS: end,
      ...config.review, MODEL_ID: model, SECRET_ARN: secret },
  });
  grantConversation(fn, counters.tableArn, config);
  const api = new HttpApi(stack, "Chat", {
    corsPreflight: { allowOrigins: [origin], allowHeaders: ["authorization", "content-type"],
      allowMethods: [CorsHttpMethod.POST], maxAge: Duration.minutes(5) },
  });
  api.addRoutes({
    path: "/conversation", methods: [HttpMethod.POST],
    authorizer: new HttpJwtAuthorizer("Team", `https://cognito-idp.${region}.amazonaws.com/${pool}`, {
      jwtAudience: [client],
    }),
    authorizationScopes: ["toyama-preview/read"], integration: new HttpLambdaIntegration("Route", fn),
  });
  const stage = api.defaultStage!.node.defaultChild as CfnStage;
  stage.defaultRouteSettings = { throttlingBurstLimit: 6, throttlingRateLimit: 3 };
  new CfnOutput(stack, "ConversationOrigin", { value: api.apiEndpoint });
  new CfnOutput(stack, "CounterTable", { value: counters.tableName });
  new CfnOutput(stack, "TrialEndMs", { value: end });
  new CfnOutput(stack, "FunctionName", { value: fn.functionName });
  return stack;
}

if (require.main === module) conversationStack(new App(), process.env);
