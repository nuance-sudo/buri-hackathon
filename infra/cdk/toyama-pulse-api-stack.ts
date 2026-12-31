import { join } from "node:path";
import { CfnOutput, CfnParameter, Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import type { StackProps } from "aws-cdk-lib";
import { CfnStage, CorsHttpMethod, HttpApi, HttpMethod } from "aws-cdk-lib/aws-apigatewayv2";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import { Architecture, Code, Function, Runtime, WebFunction, WebFunctionAuthType, WebFunctionCode, WebFunctionRuntime } from "aws-cdk-lib/aws-lambda";
import { BlockPublicAccess, Bucket, BucketEncryption } from "aws-cdk-lib/aws-s3";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { PolicyStatement, Role, ServicePrincipal } from "aws-cdk-lib/aws-iam";
import { CfnSchedule } from "aws-cdk-lib/aws-scheduler";
import { createPreview, previewVersion } from "./preview";
import { apiDistributionId, grantDistributionInvoke } from "./edge-auth";
import type { Construct } from "constructs";

interface ToyamaPulseApiStackProps extends StackProps {
  emulator: boolean;
  preview?: boolean;
  publicSite?: boolean;
  allowedOrigin?: string;
  toyamaSha256?: string;
  eventBucket?: string;
  dailyBucket?: string;
  assetRoot?: string;
}

const dailyKey = "daily/preview.zip";

function validBucketName(name: unknown): name is string {
  return typeof name === "string" && /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(name) &&
    !name.includes("..") && !/^\d+\.\d+\.\d+\.\d+$/.test(name) &&
    !/^(xn--|sthree-|sthree-configurator)/.test(name) && !/(-s3alias|--ol-s3)$/.test(name);
}

export class ToyamaPulseApiStack extends Stack {
  constructor(scope: Construct, id: string, {
    emulator, allowedOrigin, preview, publicSite, toyamaSha256, dailyBucket, eventBucket, assetRoot = join(__dirname, "../../../dist"), ...props
  }: ToyamaPulseApiStackProps) {
    super(scope, id, props);

    if (toyamaSha256 !== undefined && (
      !preview || emulator || typeof toyamaSha256 !== "string" ||
      toyamaSha256.length !== 64 || !/^[a-f0-9]+$/.test(toyamaSha256)
    )) {
      throw new Error("toyamaSha256 requires deployMode=preview and a lowercase 64-digit SHA-256");
    }
    if (eventBucket !== undefined && (
      !preview || emulator || !toyamaSha256 || !validBucketName(eventBucket)
    )) throw new Error("eventBucket requires authenticated Toyama preview or public site and a valid bucket");
    if (dailyBucket !== undefined && (
      !preview || emulator || !toyamaSha256 || !validBucketName(dailyBucket)
    )) {
      throw new Error("dailyBucket requires deployMode=preview, toyamaSha256 and a valid S3 bucket name");
    }
    if (publicSite && (!preview || !toyamaSha256)) {
      throw new Error("Public access requires a separately approved fixed archive");
    }
    const distributionId = apiDistributionId(this, publicSite === true);
    const snapshotVersion = toyamaSha256 ? `toyama-${toyamaSha256.slice(0, 16)}` : previewVersion;
    const team = preview ? createPreview(this, snapshotVersion, publicSite) : undefined;
    const snapshotBucket = new Bucket(this, "SnapshotBucket", {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      versioned: true,
      ...(team ? { enforceSSL: true, lifecycleRules: [{ noncurrentVersionExpiration: Duration.days(7) }] } : {}),
    });

    let code: Code;
    if (emulator) {
      const codeBucket = new CfnParameter(this, "CodeBucket", { type: "String" });
      const codeKey = new CfnParameter(this, "CodeKey", { type: "String" });
      code = Code.fromBucket(Bucket.fromBucketName(this, "CodeAssets", codeBucket.valueAsString), codeKey.valueAsString);
    } else {
      code = Code.fromAsset(join(assetRoot, toyamaSha256 ? "lambda-toyama" : "lambda", "code"));
    }

    if (dailyBucket && toyamaSha256) {
      const refreshFn = new Function(this, "RefreshFunction", {
        runtime: Runtime.NODEJS_24_X,
        architecture: Architecture.X86_64,
        handler: "refresh.handler",
        code,
        memorySize: 2048,
        timeout: Duration.seconds(180),
        logGroup: new LogGroup(this, "RefreshLogs", {
          retention: RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY,
        }),
        environment: {
          DAILY_BUCKET: dailyBucket,
          SNAPSHOT_BUCKET: snapshotBucket.bucketName,
          DAILY_KEY: dailyKey,
          TOYAMA_SHA256: toyamaSha256,
        },
      });
      const dailyArn = (key: string) => `arn:${this.partition}:s3:::${dailyBucket}/${key}`;
      refreshFn.addToRolePolicy(new PolicyStatement({
        actions: ["s3:GetObject"], resources: [dailyArn("forecast/state.zip")],
      }));
      refreshFn.addToRolePolicy(new PolicyStatement({
        actions: ["s3:GetObject"],
        resources: [snapshotBucket.arnForObjects(`snapshots/${snapshotVersion}/preview.zip`)],
      }));
      refreshFn.addToRolePolicy(new PolicyStatement({
        actions: ["s3:GetObject", "s3:PutObject"], resources: [snapshotBucket.arnForObjects(dailyKey)],
      }));
      const schedulerRole = new Role(this, "RefreshSchedulerRole", {
        assumedBy: new ServicePrincipal("scheduler.amazonaws.com"),
      });
      refreshFn.grantInvoke(schedulerRole);
      new CfnSchedule(this, "RefreshSchedule", {
        flexibleTimeWindow: { mode: "OFF" },
        scheduleExpression: "cron(40 8 * * ? *)",
        scheduleExpressionTimezone: "Asia/Tokyo",
        endDate: "2027-01-12T01:00:00.000Z",
        state: "ENABLED",
        target: {
          arn: refreshFn.functionArn,
          roleArn: schedulerRole.roleArn,
          retryPolicy: { maximumRetryAttempts: 1, maximumEventAgeInSeconds: 3600 },
        },
      });
      new CfnOutput(this, "RefreshFunctionName", { value: refreshFn.functionName });
    }

    new CfnOutput(this, "SnapshotBucketName", { value: snapshotBucket.bucketName });

    if (publicSite && team && toyamaSha256) {
      const map = new WebFunction(this, "PublicMap", {
        runtime: WebFunctionRuntime.NODEJS_24_X,
        code: WebFunctionCode.fromAssetToManagedBucket(join(assetRoot, "map-web", "code")),
        logGroup: new LogGroup(this, "MapLogs", {
          retention: RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY,
        }),
        timeout: Duration.seconds(30),
        maxConcurrencyPerEnvironment: 4,
        defaultEndpointAuth: distributionId ? WebFunctionAuthType.IAM_AUTH : WebFunctionAuthType.APPLICATION_MANAGED,
        defaultEndpoint: { maxEnvironments: 2, rateLimit: 100 },
        environment: {
          ALLOWED_ORIGIN: team.origin, USER_POOL_ID: team.pool.userPoolId,
          PREVIEW_CLIENT_ID: team.client.userPoolClientId, PUBLIC_EVENT: "burikaigi2027",
          SNAPSHOT_BUCKET: snapshotBucket.bucketName,
          ...(eventBucket ? { EVENT_BUCKET: eventBucket } : {}),
          SNAPSHOT_VERSION: snapshotVersion, TOYAMA_SHA256: toyamaSha256,
          ...(dailyBucket ? { DAILY_KEY: dailyKey } : {}),
        },
      });
      if (eventBucket) map.addToRolePolicy(new PolicyStatement({
        actions: ["s3:GetObject"], resources: [`arn:aws:s3:::${eventBucket}/events/derived/map-events.json`],
      }));
      if (distributionId) grantDistributionInvoke(map, distributionId);
      map.addToRolePolicy(new PolicyStatement({
        actions: ["s3:GetObject"],
        resources: [
          snapshotBucket.arnForObjects(`snapshots/${snapshotVersion}/preview.zip`),
          ...(dailyBucket ? [snapshotBucket.arnForObjects(dailyKey)] : []),
        ],
      }));
      new CfnOutput(this, "ApiEndpoint", { value: "https://" + map.endpoint.domainName });
      new CfnOutput(this, "MapRevision", { value: map.revisionId });
      return;
    }

    const apiFn = new Function(this, "AnalyticsApiFunction", {
      runtime: Runtime.NODEJS_24_X,
      handler: "index.handler",
      code,
      memorySize: toyamaSha256 ? 1024 : 512,
      ...(toyamaSha256 ? { architecture: Architecture.X86_64 } : {}),
      timeout: Duration.seconds(25),
      ...(team ? {
        logGroup: new LogGroup(this, "ApiLogs", {
          retention: RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.DESTROY,
        }),
      } : {}),
      environment: {
        SNAPSHOT_BUCKET: snapshotBucket.bucketName,
        SNAPSHOT_POINTER_KEY: "snapshots/current.json",
        ...(team ? {
          ALLOWED_ORIGIN: team.origin,
          PREVIEW_CLIENT_ID: team.client.userPoolClientId,
          SNAPSHOT_VERSION: snapshotVersion,
          ...(toyamaSha256 ? { TOYAMA_SHA256: toyamaSha256 } : {}),
          ...(dailyBucket ? { DAILY_KEY: dailyKey } : {}),
        } : allowedOrigin ? { ALLOWED_ORIGIN: allowedOrigin } : {}),
      },
    });
    if (toyamaSha256) {
      apiFn.addToRolePolicy(new PolicyStatement({
        actions: ["s3:GetObject"],
        resources: [snapshotBucket.arnForObjects(`snapshots/${snapshotVersion}/preview.zip`)],
      }));
      if (dailyBucket) {
        apiFn.addToRolePolicy(new PolicyStatement({
          actions: ["s3:GetObject"],
          resources: [snapshotBucket.arnForObjects(dailyKey)],
        }));
      }
    } else if (team) {
      // Without ListBucket, a missing manifest returns 403 instead of 404 before seeding.
      apiFn.addToRolePolicy(new PolicyStatement({
        actions: ["s3:ListBucket"], resources: [snapshotBucket.bucketArn],
      }));
      apiFn.addToRolePolicy(new PolicyStatement({
        actions: ["s3:GetObject"],
        resources: [snapshotBucket.arnForObjects(`snapshots/${previewVersion}/*`)],
      }));
    } else {
      snapshotBucket.grantRead(apiFn);
    }

    const integration = new HttpLambdaIntegration("AnalyticsProxy", apiFn);
    const api = new HttpApi(this, "AnalyticsHttpApi", team ? {
      defaultAuthorizer: team.authorizer,
      defaultAuthorizationScopes: [team.scope],
      corsPreflight: {
        allowOrigins: [team.origin],
        allowMethods: [CorsHttpMethod.GET],
        allowHeaders: ["authorization"],
        exposeHeaders: ["x-snapshot-version"],
      },
    } : { defaultIntegration: integration });
    if (team) {
      const stage = api.defaultStage!.node.defaultChild as CfnStage;
      stage.defaultRouteSettings = { throttlingBurstLimit: 40, throttlingRateLimit: 15 };
    }
    const paths = [
      "/health", "/locations", "/pedestrian-counts", "/pedestrian-profiles", "/pedestrian-dates",
      "/weather-hourly", "/events", "/location-context", "/mesh-profiles",
      "/transit-stop-hourly", "/location-tram-access", "/transit-network",
    ];
    if (toyamaSha256) paths.push("/forecast", "/map-bootstrap");
    if (eventBucket) {
      apiFn.addEnvironment("EVENT_BUCKET", eventBucket);
      apiFn.addToRolePolicy(new PolicyStatement({
        actions: ["s3:GetObject"], resources: [`arn:aws:s3:::${eventBucket}/events/derived/map-events.json`],
      }));
      paths.push("/event-areas");
    }
    for (const path of paths) {
      api.addRoutes({ path, methods: [HttpMethod.GET], integration });
    }

    new CfnOutput(this, "ApiFunctionName", { value: apiFn.functionName });
    new CfnOutput(this, "ApiId", { value: api.apiId });
    new CfnOutput(this, "ApiEndpoint", { value: api.apiEndpoint });
  }
}
