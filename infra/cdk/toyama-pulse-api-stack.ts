import { join } from "node:path";
import { CfnOutput, CfnParameter, Duration, Stack } from "aws-cdk-lib";
import type { StackProps } from "aws-cdk-lib";
import { HttpApi, HttpMethod } from "aws-cdk-lib/aws-apigatewayv2";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import { Code, Function, Runtime } from "aws-cdk-lib/aws-lambda";
import { BlockPublicAccess, Bucket, BucketEncryption } from "aws-cdk-lib/aws-s3";
import type { Construct } from "constructs";

interface ToyamaPulseApiStackProps extends StackProps {
  emulator: boolean;
  allowedOrigin?: string;
}

export class ToyamaPulseApiStack extends Stack {
  constructor(scope: Construct, id: string, { emulator, allowedOrigin, ...props }: ToyamaPulseApiStackProps) {
    super(scope, id, props);

    const snapshotBucket = new Bucket(this, "SnapshotBucket", {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      versioned: true,
    });

    let code: Code;
    if (emulator) {
      const codeBucket = new CfnParameter(this, "CodeBucket", { type: "String" });
      const codeKey = new CfnParameter(this, "CodeKey", { type: "String" });
      code = Code.fromBucket(Bucket.fromBucketName(this, "CodeAssets", codeBucket.valueAsString), codeKey.valueAsString);
    } else {
      code = Code.fromAsset(join(__dirname, "../../../dist/lambda/code"));
    }

    const apiFn = new Function(this, "AnalyticsApiFunction", {
      runtime: Runtime.NODEJS_20_X,
      handler: "index.handler",
      code,
      memorySize: 512,
      timeout: Duration.seconds(25),
      environment: {
        SNAPSHOT_BUCKET: snapshotBucket.bucketName,
        SNAPSHOT_POINTER_KEY: "snapshots/current.json",
        ...(allowedOrigin ? { ALLOWED_ORIGIN: allowedOrigin } : {}),
      },
    });
    snapshotBucket.grantRead(apiFn);

    const integration = new HttpLambdaIntegration("AnalyticsProxy", apiFn);
    const api = new HttpApi(this, "AnalyticsHttpApi", { defaultIntegration: integration });
    for (const path of [
      "/health", "/locations", "/pedestrian-counts", "/pedestrian-profiles", "/pedestrian-dates",
      "/weather-hourly", "/events", "/location-context", "/mesh-profiles",
      "/transit-stop-hourly", "/location-tram-access", "/transit-network",
    ]) {
      api.addRoutes({ path, methods: [HttpMethod.GET], integration });
    }

    new CfnOutput(this, "SnapshotBucketName", { value: snapshotBucket.bucketName });
    new CfnOutput(this, "ApiFunctionName", { value: apiFn.functionName });
    new CfnOutput(this, "ApiId", { value: api.apiId });
    new CfnOutput(this, "ApiEndpoint", { value: api.apiEndpoint });
  }
}
