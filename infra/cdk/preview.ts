import { CfnOutput, Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import { CfnApp, CfnBranch } from "aws-cdk-lib/aws-amplify";
import {
  AccountRecovery, FeaturePlan, ManagedLoginVersion, OAuthScope,
  ResourceServerScope, UserPool, UserPoolClientIdentityProvider,
} from "aws-cdk-lib/aws-cognito";
import { HttpUserPoolAuthorizer } from "aws-cdk-lib/aws-apigatewayv2-authorizers";

export const previewVersion = "synthetic-v1";

export function createPreview(stack: Stack, snapshotVersion: string, publicSite = false) {
  const app = new CfnApp(stack, "PreviewWeb", {
    name: publicSite ? "kanburi" : "toyama-pulse-preview",
    platform: "WEB",
    enableBranchAutoDeletion: false,
    basicAuthConfig: { enableBasicAuth: false },
  });
  const branch = new CfnBranch(stack, "PreviewBranch", {
    appId: app.attrAppId,
    branchName: "preview",
    enableAutoBuild: false,
    enablePullRequestPreview: false,
    stage: "DEVELOPMENT",
  });
  const origin = `https://${branch.branchName}.${app.attrDefaultDomain}`;
  const pool = new UserPool(stack, "PreviewUsers", {
    featurePlan: FeaturePlan.LITE,
    selfSignUpEnabled: publicSite,
    signInAliases: publicSite ? { email: true } : { username: true },
    ...(publicSite ? { autoVerify: { email: true }, signInCaseSensitive: false,
      standardAttributes: { email: { required: true, mutable: true } } } : {}),
    accountRecovery: publicSite ? AccountRecovery.EMAIL_ONLY : AccountRecovery.NONE,
    passwordPolicy: { minLength: 12, tempPasswordValidity: Duration.days(7) },
    removalPolicy: publicSite ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
  });
  const domain = pool.addDomain("Login", {
    cognitoDomain: { domainPrefix: `toyama-preview-${app.attrAppId}` },
    managedLoginVersion: ManagedLoginVersion.CLASSIC_HOSTED_UI,
  });
  const read = new ResourceServerScope({
    scopeName: "read", scopeDescription: "Read the synthetic PULSE and TRAM snapshot",
  });
  const server = pool.addResourceServer("PreviewApi", { identifier: "toyama-preview", scopes: [read] });
  const scope = OAuthScope.resourceServer(server, read);
  const client = pool.addClient("PreviewBrowser", {
    generateSecret: false,
    preventUserExistenceErrors: true,
    enableTokenRevocation: true,
    supportedIdentityProviders: [UserPoolClientIdentityProvider.COGNITO],
    accessTokenValidity: Duration.minutes(10),
    idTokenValidity: Duration.minutes(10),
    refreshTokenValidity: Duration.hours(1),
    oAuth: {
      flows: { authorizationCodeGrant: true },
      scopes: [OAuthScope.OPENID, scope],
      callbackUrls: [`${origin}/`],
      logoutUrls: [`${origin}/`],
    },
  });
  client.node.addDependency(server);
  const authorizer = new HttpUserPoolAuthorizer("PreviewJwt", pool, { userPoolClients: [client] });
  new CfnOutput(stack, "UserPoolId", { value: pool.userPoolId });
  new CfnOutput(stack, "ClientId", { value: client.userPoolClientId });
  new CfnOutput(stack, "LoginOrigin", { value: domain.baseUrl() });
  new CfnOutput(stack, "WebOrigin", { value: origin });
  new CfnOutput(stack, "WebAppId", { value: app.attrAppId });
  new CfnOutput(stack, "SnapshotVersion", { value: snapshotVersion });
  return { origin, client, authorizer, scope: scope.scopeName };
}
