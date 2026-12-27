import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CfnOutput, Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import { CfnApp, CfnBranch } from "aws-cdk-lib/aws-amplify";
import {
  AccountRecovery, CfnManagedLoginBranding, FeaturePlan, ManagedLoginVersion, OAuthScope,
  ResourceServerScope, UserPool, UserPoolClientIdentityProvider,
} from "aws-cdk-lib/aws-cognito";
import { HttpUserPoolAuthorizer } from "aws-cdk-lib/aws-apigatewayv2-authorizers";

export const previewVersion = "synthetic-v1";

export function createPreview(stack: Stack, snapshotVersion: string, publicSite = false) {
  const app = new CfnApp(stack, "PreviewWeb", {
    name: publicSite ? "kanburi" : "toyama-pulse-preview",
    platform: "WEB",
    // Moonshine's threaded WebAssembly worker needs cross-origin isolation.
    customHeaders: JSON.stringify({ customHeaders: [{ pattern: "**/*", headers: [
      { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
      { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
    ] }] }),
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
    featurePlan: publicSite ? FeaturePlan.ESSENTIALS : FeaturePlan.LITE,
    selfSignUpEnabled: publicSite,
    signInAliases: publicSite ? { email: true } : { username: true },
    ...(publicSite ? { autoVerify: { email: true }, signInCaseSensitive: false,
      userVerification: {
        emailSubject: "【勘ぶり。】確認コード",
        emailBody: "勘ぶり。の確認コードは {####} です。<br>心当たりがない場合は、このメールを破棄してください。",
      },
      standardAttributes: { email: { required: true, mutable: true } } } : {}),
    accountRecovery: publicSite ? AccountRecovery.EMAIL_ONLY : AccountRecovery.NONE,
    passwordPolicy: { minLength: 12, tempPasswordValidity: Duration.days(7) },
    removalPolicy: publicSite ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
  });
  const domain = pool.addDomain("Login", {
    cognitoDomain: { domainPrefix: `toyama-preview-${app.attrAppId}` },
    managedLoginVersion: publicSite ? ManagedLoginVersion.NEWER_MANAGED_LOGIN : ManagedLoginVersion.CLASSIC_HOSTED_UI,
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
  if (publicSite) {
    const branding = new CfnManagedLoginBranding(stack, "PublicLoginBranding", {
      userPoolId: pool.userPoolId,
      clientId: client.userPoolClientId,
      assets: [{
        category: "FORM_LOGO", colorMode: "LIGHT", extension: "PNG",
        bytes: readFileSync(join(__dirname, "../../../apps/web/public/assets/kanburi-main.png")).toString("base64"),
      }],
      settings: {
        categories: { global: { colorSchemeMode: "LIGHT" } },
        components: {
          form: { logo: { enabled: true, formInclusion: "IN", location: "CENTER", position: "TOP" } },
          pageBackground: { lightMode: { color: "eaf7ffff" }, image: { enabled: false } },
          primaryButton: { lightMode: {
            defaults: { backgroundColor: "005596ff", textColor: "ffffffff" },
            hover: { backgroundColor: "003e73ff", textColor: "ffffffff" },
            active: { backgroundColor: "003e73ff", textColor: "ffffffff" },
          } },
        },
      },
    });
    domain.node.addDependency(branding);
  }
  const authorizer = new HttpUserPoolAuthorizer("PreviewJwt", pool, { userPoolClients: [client] });
  new CfnOutput(stack, "UserPoolId", { value: pool.userPoolId });
  new CfnOutput(stack, "ClientId", { value: client.userPoolClientId });
  new CfnOutput(stack, "LoginOrigin", { value: domain.baseUrl() });
  new CfnOutput(stack, "WebOrigin", { value: origin });
  new CfnOutput(stack, "WebAppId", { value: app.attrAppId });
  new CfnOutput(stack, "SnapshotVersion", { value: snapshotVersion });
  return { origin, pool, client, authorizer, scope: scope.scopeName };
}
