import { App, CfnOutput, Stack } from "aws-cdk-lib";
import { CfnCachePolicy, CfnDistribution, CfnOriginAccessControl, OriginRequestPolicy } from "aws-cdk-lib/aws-cloudfront";
import { CfnSubscription } from "aws-cdk-lib/aws-pricingplanmanager";
import { CfnWebACL } from "aws-cdk-lib/aws-wafv2";

const posts = ["/conversation", "/event/conversation", "/test-log"];

export function apiEdgeStack(app: App) {
  const context = (key: string) => app.node.tryGetContext(key);
  function origin(key: string): string {
    const value = context(key);
    if (typeof value !== "string" || !/^https:\/\/[a-z0-9]+\.[a-z0-9]+\.lambda-web\.ap-northeast-1\.on\.aws$/.test(value))
      throw new Error(`Expected Tokyo Web Function URL for ${key}`);
    return new URL(value).hostname;
  }
  function toggle(key: string) {
    const value = context(key);
    if (value !== undefined && !["true", "false"].includes(value)) throw new Error(`Invalid ${key}`);
    return value === "true";
  }
  const analytics = origin("analyticsOrigin");
  const conversation = origin("conversationOrigin");
  if (analytics === conversation) throw new Error("Expected different origins");
  const stack = new Stack(app, "KanburiApiEdge", { env: { region: "us-east-1" } });
  const visibility = (metricName: string) => ({
    metricName, cloudWatchMetricsEnabled: true, sampledRequestsEnabled: false,
  });
  function rateRule(name: string, priority: number, fallback: number,
    scopeDownStatement?: CfnWebACL.StatementProperty): CfnWebACL.RuleProperty {
    const limit = context(name + "Limit") ?? String(fallback);
    if (!/^[1-9]\d+$/.test(limit) || Number(limit) > 2_000_000_000) throw new Error(`Invalid ${name}Limit`);
    return {
      name, priority, visibilityConfig: visibility(name),
      action: toggle(name + "Block") ? { block: {} } : { count: {} },
      statement: { rateBasedStatement: {
        aggregateKeyType: "IP", evaluationWindowSec: 300, limit: Number(limit), scopeDownStatement,
      } },
    };
  }
  const rules = [rateRule("allApi", 1, 6000)];
  if (toggle("splitConversation")) {
    rules.unshift(rateRule("conversation", 0, 600, {
      orStatement: { statements: posts.slice(0, 2).map(searchString => ({
        byteMatchStatement: {
          fieldToMatch: { uriPath: {} }, positionalConstraint: "EXACTLY", searchString,
          textTransformations: [{ priority: 0, type: "NONE" }],
        },
      })) },
    }));
  }
  const acl = new CfnWebACL(stack, "ApiAcl", {
    scope: "CLOUDFRONT", defaultAction: { allow: {} }, visibilityConfig: visibility("KanburiApi"), rules,
  });
  const oac = new CfnOriginAccessControl(stack, "WebFunctions", {
    originAccessControlConfig: {
      name: stack.stackName, originAccessControlOriginType: "lambda",
      signingBehavior: "always-amz-auth", signingProtocol: "sigv4",
    },
  });
  // Web Functions require Authorization in the cache key even on GET.
  // A header allowlist needs a positive maximum. Both servers send no-store.
  const policy = new CfnCachePolicy(stack, "ViewerAuth", {
    cachePolicyConfig: {
      name: stack.stackName, minTtl: 0, defaultTtl: 0, maxTtl: 1,
      parametersInCacheKeyAndForwardedToOrigin: {
        enableAcceptEncodingGzip: true,
        headersConfig: { headerBehavior: "whitelist", headers: ["Authorization"] },
        cookiesConfig: { cookieBehavior: "none" },
        queryStringsConfig: { queryStringBehavior: "all" },
      },
    },
  });
  const behavior = {
    viewerProtocolPolicy: "https-only", cachePolicyId: policy.ref,
    originRequestPolicyId: OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER.originRequestPolicyId,
    compress: false,
  };
  const distribution = new CfnDistribution(stack, "Api", {
    distributionConfig: {
      enabled: toggle("serveApi"), webAclId: acl.attrArn,
      customErrorResponses: [400, 403, 404, 405, 414, 416, 500, 501, 502, 503, 504].map(errorCode => ({
        errorCode, errorCachingMinTtl: 0,
      })),
      origins: [analytics, conversation].map(domainName => ({
        id: domainName === analytics ? "analytics" : "conversation", domainName,
        originAccessControlId: oac.attrId,
        customOriginConfig: { originProtocolPolicy: "https-only", originSslProtocols: ["TLSv1.2"] },
      })),
      defaultCacheBehavior: { ...behavior, targetOriginId: "analytics", allowedMethods: ["GET", "HEAD", "OPTIONS"] },
      cacheBehaviors: posts.map(pathPattern => ({
        ...behavior, pathPattern, targetOriginId: "conversation",
        allowedMethods: ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"],
      })),
    },
  });
  new CfnSubscription(stack, "Free", {
    planFamily: "CloudFront", planTier: "FREE",
    resourceArns: [`arn:aws:cloudfront::${stack.account}:distribution/${distribution.ref}`, acl.attrArn],
  });
  new CfnOutput(stack, "ApiDistributionId", { value: distribution.ref });
  new CfnOutput(stack, "ApiOrigin", { value: "https://" + distribution.attrDomainName });
  return stack;
}

if (require.main === module) apiEdgeStack(new App());
