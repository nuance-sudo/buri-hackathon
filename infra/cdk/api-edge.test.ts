import { strict as assert } from "node:assert";
import { test } from "node:test";
import { App } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { apiEdgeStack } from "./api-edge";

const analyticsOrigin = "https://map.abc.lambda-web.ap-northeast-1.on.aws";
const conversationOrigin = "https://chat.def.lambda-web.ap-northeast-1.on.aws";
function synth(overrides = {}) {
  const stack = apiEdgeStack(new App({ context: { analyticsOrigin, conversationOrigin, ...overrides } }));
  assert.equal(stack.region, "us-east-1");
  const template = Template.fromStack(stack);
  function properties(type: string) {
    template.resourceCountIs(type, 1);
    return Object.values(template.findResources(type))[0].Properties;
  }
  return {
    config: properties("AWS::CloudFront::Distribution").DistributionConfig,
    policy: properties("AWS::CloudFront::CachePolicy").CachePolicyConfig,
    oac: properties("AWS::CloudFront::OriginAccessControl").OriginAccessControlConfig,
    acl: properties("AWS::WAFv2::WebACL"),
    plan: properties("AWS::PricingPlanManager::Subscription"),
  };
}

test("the disabled distribution and its dedicated ACL share one Free subscription", () => {
  const { config, acl, plan, oac } = synth();
  assert.equal(config.Enabled, false);
  assert.equal(acl.Scope, "CLOUDFRONT");
  assert.deepEqual(config.WebACLId, { "Fn::GetAtt": ["ApiAcl", "Arn"] });
  assert.equal(plan.PlanFamily, "CloudFront");
  assert.equal(plan.PlanTier, "FREE");
  assert.deepEqual(plan.ResourceArns, [
    { "Fn::Join": ["", ["arn:aws:cloudfront::", { Ref: "AWS::AccountId" }, ":distribution/", { Ref: "Api" }]] },
    config.WebACLId,
  ]);
  assert.equal(oac.OriginAccessControlOriginType, "lambda");
  assert.equal(oac.SigningBehavior, "always-amz-auth");
  assert.equal(oac.SigningProtocol, "sigv4");
  assert.equal(config.Origins.length, 2);
  for (const [index, url] of [analyticsOrigin, conversationOrigin].entries()) {
    const origin = config.Origins[index];
    assert.equal(origin.DomainName, new URL(url).hostname);
    assert.equal(origin.Id, index ? "conversation" : "analytics");
    assert.deepEqual(origin.OriginAccessControlId, { "Fn::GetAtt": ["WebFunctions", "Id"] });
    assert.equal(origin.CustomOriginConfig.OriginProtocolPolicy, "https-only");
  }
  assert.equal(acl.Rules.length, 1);
  assert.deepEqual(acl.Rules[0].Action, { Count: {} });
  assert.deepEqual(acl.Rules[0].Statement.RateBasedStatement,
    { AggregateKeyType: "IP", EvaluationWindowSec: 300, Limit: 6000 });
});

test("only the three exact POST paths use conversation, with viewer headers except Host and no cache", () => {
  const { config, policy } = synth({ serveApi: "true" });
  assert.equal(policy.MinTTL, 0);
  assert.equal(policy.DefaultTTL, 0);
  assert.equal(policy.MaxTTL, 1);
  assert.deepEqual(policy.ParametersInCacheKeyAndForwardedToOrigin.HeadersConfig,
    { HeaderBehavior: "whitelist", Headers: ["Authorization"] });
  for (const error of config.CustomErrorResponses) assert.equal(error.ErrorCachingMinTTL, 0);
  assert.equal(config.Enabled, true);
  assert.deepEqual(config.CacheBehaviors.map((b: { PathPattern: string }) => b.PathPattern),
    ["/conversation", "/event/conversation", "/test-log"]);
  for (const b of [config.DefaultCacheBehavior, ...config.CacheBehaviors]) {
    assert.equal(b.ViewerProtocolPolicy, "https-only");
    assert.equal(b.TargetOriginId, b.PathPattern ? "conversation" : "analytics");
    assert.ok(b.AllowedMethods.includes("OPTIONS") && b.AllowedMethods.includes("GET"));
    assert.equal(b.AllowedMethods.includes("POST"), !!b.PathPattern);
    assert.deepEqual(b.CachePolicyId, { Ref: "ViewerAuth" });
    assert.equal(b.OriginRequestPolicyId, "b689b0a8-53d0-40ab-baf2-68738e2966ac");
    assert.equal(b.Compress, false);
  }
});

test("the optional conversation rate rule can be evaluated and enforced independently", () => {
  const { acl } = synth({ splitConversation: "true", conversationLimit: "450", allApiBlock: "true" });
  const [chat, all] = acl.Rules;
  assert.deepEqual(chat.Action, { Count: {} });
  assert.deepEqual(all.Action, { Block: {} });
  const rate = chat.Statement.RateBasedStatement;
  assert.equal(rate.Limit, 450);
  assert.deepEqual(rate.ScopeDownStatement.OrStatement.Statements.map(
    (s: { ByteMatchStatement: { SearchString: string } }) => s.ByteMatchStatement.SearchString),
    ["/conversation", "/event/conversation"]);
});

test("rejects ambiguous origins and unsafe flags", () => {
  for (const options of [{ analyticsOrigin: conversationOrigin }, { analyticsOrigin: analyticsOrigin + ".example" },
    { conversationOrigin: "https://example.org" }, { serveApi: "yes" }, { allApiLimit: "0" }])
    assert.throws(() => synth(options));
});
