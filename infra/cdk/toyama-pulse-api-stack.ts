import { join } from "node:path";
import { CfnOutput, CfnParameter, Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import type { StackProps } from "aws-cdk-lib";
import { CfnStage, CorsHttpMethod, HttpApi, HttpMethod } from "aws-cdk-lib/aws-apigatewayv2";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import { Architecture, Code, Function, Runtime } from "aws-cdk-lib/aws-lambda";
import { BlockPublicAccess, Bucket, BucketEncryption } from "aws-cdk-lib/aws-s3";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { PolicyStatement } from "aws-cdk-lib/aws-iam";
import { createPreview, previewVersion } from "./preview";
import type { Construct } from "constructs";

interface ToyamaPulseApiStackProps extends StackProps {
  emulator: boolean;
  preview?: boolean;
  allowedOrigin?: string;
  toyamaSha256?: string;
  assetRoot?: string;
}

export class ToyamaPulseApiStack extends Stack {
  constructor(scope: Construct, id: string, {
    emulator, allowedOrigin, preview, toyamaSha256, assetRoot = join(__dirname, "../../../dist"), ...props
  }: ToyamaPulseApiStackProps) {
    super(scope, id, props);

    if (toyamaSha256 !== undefined && (
      !preview || emulator || typeof toyamaSha256 !== "string" ||
      toyamaSha256.length !== 64 || !/^[a-f0-9]+$/.test(toyamaSha256)
    )) {
      throw new Error("toyamaSha256 requires deployMode=preview and a lowercase 64-digit SHA-256");
    }
    const snapshotVersion = toyamaSha256 ? `toyama-${toyamaSha256.slice(0, 16)}` : previewVersion;
    const team = preview ? createPreview(this, snapshotVersion) : undefined;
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
        } : allowedOrigin ? { ALLOWED_ORIGIN: allowedOrigin } : {}),
      },
    });
    if (toyamaSha256) {
      apiFn.addToRolePolicy(new PolicyStatement({
        actions: ["s3:GetObject"],
        resources: [snapshotBucket.arnForObjects(`snapshots/${snapshotVersion}/preview.zip`)],
      }));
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
    if (toyamaSha256) paths.push("/forecast");
    for (const path of paths) {
      api.addRoutes({ path, methods: [HttpMethod.GET], integration });
    }

    new CfnOutput(this, "SnapshotBucketName", { value: snapshotBucket.bucketName });
    new CfnOutput(this, "ApiFunctionName", { value: apiFn.functionName });
    new CfnOutput(this, "ApiId", { value: api.apiId });
    new CfnOutput(this, "ApiEndpoint", { value: api.apiEndpoint });
  }
}
