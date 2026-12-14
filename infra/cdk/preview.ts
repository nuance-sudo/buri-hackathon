import { CfnOutput, RemovalPolicy, Stack } from "aws-cdk-lib";
import { CfnApp, CfnBranch } from "aws-cdk-lib/aws-amplify";
import { Secret } from "aws-cdk-lib/aws-secretsmanager";

export const previewVersion = "synthetic-v1";

export function createPreview(stack: Stack) {
  const secret = new Secret(stack, "TeamAccess", {
    generateSecretString: { excludePunctuation: true, passwordLength: 32 },
    removalPolicy: RemovalPolicy.DESTROY,
  });
  const app = new CfnApp(stack, "PreviewWeb", {
    name: "toyama-pulse-preview",
    platform: "WEB",
    enableBranchAutoDeletion: false,
    basicAuthConfig: {
      enableBasicAuth: true,
      username: "team",
      // CloudFormation resolves this Secrets Manager reference at deployment.
      password: secret.secretValue.unsafeUnwrap(),
    },
  });
  const branch = new CfnBranch(stack, "PreviewBranch", {
    appId: app.attrAppId,
    branchName: "preview",
    enableAutoBuild: false,
    enablePullRequestPreview: false,
    stage: "DEVELOPMENT",
  });
  const origin = `https://${branch.branchName}.${app.attrDefaultDomain}`;
  new CfnOutput(stack, "WebOrigin", { value: origin });
  new CfnOutput(stack, "WebAppId", { value: app.attrAppId });
  new CfnOutput(stack, "TeamSecret", { value: secret.secretArn });
  new CfnOutput(stack, "SnapshotVersion", { value: previewVersion });
  return { origin, secret };
}
