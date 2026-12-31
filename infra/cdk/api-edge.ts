import { App, CfnOutput, Stack } from "aws-cdk-lib";
import { CachePolicy, CfnDistribution, CfnOriginAccessControl, OriginRequestPolicy } from "aws-cdk-lib/aws-cloudfront";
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
  // A path-scoped second rule made the ACL ineligible for Free.
  if (context("splitConversation") !== undefined || context("conversationBlock") !== undefined ||
      context("conversationLimit") !== undefined) throw new Error("Separate conversation rate rule is unavailable on Free");
  const limit = context("allApiLimit") ?? "6000";
  if (!/^[1-9]\d+$/.test(limit) || Number(limit) > 2_000_000_000) throw new Error("Invalid allApiLimit");
  const acl = new CfnWebACL(stack, "ApiAcl", {
    scope: "CLOUDFRONT", defaultAction: { allow: {} }, visibilityConfig: visibility("KanburiApi"),
    rules: [{
      name: "allApi", priority: 1, visibilityConfig: visibility("allApi"),
      action: toggle("allApiBlock") ? { block: {} } : { count: {} },
      statement: { rateBasedStatement: {
        aggregateKeyType: "IP", evaluationWindowSec: 300, limit: Number(limit),
      } },
    }],
  });
  const oac = new CfnOriginAccessControl(stack, "WebFunctions", {
    originAccessControlConfig: {
      name: stack.stackName, originAccessControlOriginType: "lambda",
      signingBehavior: "always-amz-auth", signingProtocol: "sigv4",
    },
  });
  // Free only accepts managed policies. Forward viewer headers except Host with caching off.
  const behavior = {
    viewerProtocolPolicy: "https-only", cachePolicyId: CachePolicy.CACHING_DISABLED.cachePolicyId,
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
