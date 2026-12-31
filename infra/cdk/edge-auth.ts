import { ArnFormat, Stack } from "aws-cdk-lib";
import { PolicyStatement, ServicePrincipal } from "aws-cdk-lib/aws-iam";
import type { WebFunction } from "aws-cdk-lib/aws-lambda";

export function apiDistributionId(stack: Stack, publicSite: boolean): string | undefined {
  const id = stack.node.tryGetContext("apiDistributionId");
  if (!publicSite) {
    if (id !== undefined) throw new Error("apiDistributionId requires a public stack");
    return undefined;
  }
  if (id === undefined) throw new Error("Public stacks require apiDistributionId or explicit direct mode");
  if (id === "direct") return undefined;
  if (typeof id !== "string" || !/^E[A-Z0-9]{9,19}$/.test(id)) {
    throw new Error("Invalid apiDistributionId");
  }
  return id;
}

export function grantDistributionInvoke(fn: WebFunction, distributionId: string) {
  const sourceArn = Stack.of(fn).formatArn({
    service: "cloudfront", region: "", resource: "distribution",
    resourceName: distributionId, arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
  });
  fn.addToResourcePolicy(new PolicyStatement({
    principals: [new ServicePrincipal("cloudfront.amazonaws.com")],
    actions: ["lambda:InvokeWebFunctionEndpoint"],
    resources: [fn.endpoint.endpointArn],
    conditions: { StringEquals: { "aws:SourceArn": sourceArn } },
  }));
}
