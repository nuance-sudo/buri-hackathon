import { validBucketName } from "./bucket-name";
import { join } from "node:path";
import { App, CfnOutput, Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import { PolicyDocument, PolicyStatement, Role, ServicePrincipal } from "aws-cdk-lib/aws-iam";
import { LambdaDestination } from "aws-cdk-lib/aws-s3-notifications";
import { Code, Function, Runtime, WebFunction, WebFunctionAuthType, WebFunctionCode, WebFunctionRuntime } from "aws-cdk-lib/aws-lambda";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { EventType, BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from "aws-cdk-lib/aws-s3";
import { Secret } from "aws-cdk-lib/aws-secretsmanager";

// Separate entry point: synthesizing the analytics or conversation app never creates an MCP endpoint.
export function eventMcpStack(app: App, asset = join(__dirname, "../../../apps/event-mcp/dist/intake.zip"),
  processor?: string, outputBucket?: string) {
  const stack = new Stack(app, "KanburiEventMcp", { env: { region: "ap-northeast-1" } });
  const candidates = new Bucket(stack, "Candidates", {
    blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
    objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
    encryption: BucketEncryption.S3_MANAGED,
    enforceSSL: true,
    removalPolicy: RemovalPolicy.RETAIN,
  });
  const token = new Secret(stack, "Bearer", {
    // Generate a plain 64-character hex string in AWS. The handler expects SecretString, not JSON.
    generateSecretString: {
      passwordLength: 64, excludeUppercase: true, excludePunctuation: true,
      excludeCharacters: "ghijklmnopqrstuvwxyz", includeSpace: false, requireEachIncludedType: false,
    },
    removalPolicy: RemovalPolicy.RETAIN,
  });
  const logs = new LogGroup(stack, "IntakeLogs", {
    retention: RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY,
  });
  const prefixes = ["raw/grok-x", "raw/grok-web", "sources/candidates", "sources/issues", "test"];
  const role = new Role(stack, "IntakeRole", {
    assumedBy: new ServicePrincipal("lambda.amazonaws.com"),
    // Attach permissions with the role so a revision cannot start before its policy exists.
    inlinePolicies: {
      Intake: new PolicyDocument({ statements: [
        new PolicyStatement({
          actions: ["logs:CreateLogStream", "logs:PutLogEvents"], resources: [logs.logGroupArn],
        }),
        new PolicyStatement({
          actions: ["secretsmanager:GetSecretValue"], resources: [token.secretArn],
        }),
        new PolicyStatement({
          actions: ["s3:PutObject"],
          resources: prefixes.map(prefix => candidates.arnForObjects("events/" + prefix + "/*")),
          // The handler always sends If-None-Match: * with single-part PutObject.
          conditions: { Null: { "s3:if-none-match": "false" } },
        }),
      ] }),
    },
  });

  const fn = new WebFunction(stack, "Intake", {
    runtime: WebFunctionRuntime.NODEJS_24_X,
    code: WebFunctionCode.fromAssetToManagedBucket(asset),
    role, logGroup: logs,
    timeout: Duration.seconds(15),
    maxConcurrencyPerEnvironment: 2,
    defaultEndpointAuth: WebFunctionAuthType.APPLICATION_MANAGED,
    defaultEndpoint: { maxEnvironments: 2, rateLimit: 100 },
    environment: { EVENT_BUCKET: candidates.bucketName, TOKEN_SECRET_ARN: token.secretArn },
  });
  if (processor) {
    if (!validBucketName(outputBucket)) throw new Error("eventAreas requires a valid eventOutputBucket");
    const outputArn = `arn:aws:s3:::${outputBucket}`;
    const outputKey = "events/derived/map-events.json";
    const writer = new Function(stack, "MapEvents", {
      code: Code.fromAsset(processor), handler: "index.handler", runtime: Runtime.NODEJS_24_X,
      timeout: Duration.minutes(2), memorySize: 512,
      environment: { EVENT_BUCKET: candidates.bucketName, EVENT_OUTPUT_BUCKET: outputBucket },
    });
    const inputs = ["events/raw/grok-x/", "events/raw/grok-web/"];
    writer.addToRolePolicy(new PolicyStatement({
      actions: ["s3:ListBucket"], resources: [candidates.bucketArn],
      conditions: { StringEquals: { "s3:prefix": inputs } },
    }));
    writer.addToRolePolicy(new PolicyStatement({
      actions: ["s3:ListBucket"], resources: [outputArn],
      conditions: { StringEquals: { "s3:prefix": outputKey } },
    }));
    writer.addToRolePolicy(new PolicyStatement({
      actions: ["s3:GetObject"], resources: inputs.map(prefix => candidates.arnForObjects(prefix + "*")),
    }));
    writer.addToRolePolicy(new PolicyStatement({
      actions: ["s3:GetObject", "s3:PutObject"], resources: [`${outputArn}/${outputKey}`],
    }));
    for (const prefix of inputs)
      candidates.addEventNotification(EventType.OBJECT_CREATED, new LambdaDestination(writer), {prefix});
  }
  new CfnOutput(stack, "McpUrl", { value: "https://" + fn.endpoint.domainName + "/mcp" });
  new CfnOutput(stack, "CandidateBucket", { value: candidates.bucketName });
  new CfnOutput(stack, "RevisionId", { value: fn.revisionId });
  return stack;
}

if (require.main === module) {
  const app = new App();
  eventMcpStack(app, undefined, app.node.tryGetContext("eventAreas") === "true"
    ? join(__dirname, "../../../dist/event-processor") : undefined, app.node.tryGetContext("eventOutputBucket"));
}
