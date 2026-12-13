"""Render the Tokyo daily GPU workflow without granting the controller access to S3."""
import json
from pathlib import Path


def ref(name):
    return {"Ref": name}


def arn(name):
    return {"Fn::GetAtt": [name, "Arn"]}


def resource(service, name):
    return {"Fn::Sub": "arn:aws:" + service + ":ap-northeast-1:${AWS::AccountId}:" + name}


def allow(actions, resources, conditions=None):
    statement = {"Effect": "Allow", "Action": actions, "Resource": resources}
    if conditions:
        statement["Condition"] = conditions
    return statement


def role(principal, statements=(), condition=None, managed=None):
    trust = {"Effect": "Allow", "Principal": {"Service": principal + ".amazonaws.com"}, "Action": "sts:AssumeRole"}
    if condition:
        trust["Condition"] = condition
    props = {"AssumeRolePolicyDocument": {"Version": "2012-10-17", "Statement": [trust]}}
    if statements:
        props["Policies"] = [{"PolicyName": "DailyWorkflow", "PolicyDocument": {
            "Version": "2012-10-17", "Statement": list(statements)}}]
    if managed:
        props["ManagedPolicyArns"] = [managed]
    return {"Type": "AWS::IAM::Role", "Properties": props}


def definition():
    def step(phase, result, following):
        task = {"Type": "Task", "Resource": arn("Controller"),
                "Parameters": {"phase": phase, "execution.$": "$$.Execution.Id"},
                "ResultPath": result, "Next": following}
        if phase == "cleanup":
            task["Retry"] = [{"ErrorEquals": ["States.ALL"], "IntervalSeconds": 10, "MaxAttempts": 4}]
        else:
            task["Catch"] = [{"ErrorEquals": ["States.ALL"], "ResultPath": "$.failure", "Next": "Release"}]
        return task

    def wait(target, seconds):
        return {"Type": "Wait", "Seconds": seconds, "Next": target}

    def repeat(path, target, following):
        return {"Type": "Choice", "Choices": [{"Variable": path + ".state", "StringEquals": "wait", "Next": target}],
                "Default": following}

    return {"StartAt": "Allocate", "TimeoutSeconds": 4200, "States": {
        "Allocate": step("start", "$.job", "Needed"),
        "Needed": repeat("$.job", "WaitForCapacity", "Complete"),
        "WaitForCapacity": wait("Advance", 20),
        "Advance": step("poll", "$.job", "Pending"),
        "Pending": repeat("$.job", "WaitForCapacity", "Release"),
        "Release": step("cleanup", "$.cleanup", "Deleting"),
        "Deleting": repeat("$.cleanup", "WaitForDeletion", "CheckResult"),
        "WaitForDeletion": wait("Release", 20),
        "CheckResult": {"Type": "Choice", "Choices": [
            {"Variable": "$.failure", "IsPresent": True, "Next": "Failed"}], "Default": "Complete"},
        "Failed": {"Type": "Fail", "Error": "GPUForecastFailed"},
        "Complete": {"Type": "Succeed"},
    }}


def render():
    trial = "toyama-gpu-" + "?" * 12
    stack = resource("cloudformation", "stack/" + trial + "/*")
    function = resource("lambda", "function:" + trial)
    published = resource("lambda", "function:" + trial + ":$LATEST.PUBLISHED")
    capacity = resource("lambda", "capacity-provider:" + trial)
    repo = resource("ecr", "repository/" + trial)
    guard = resource("lambda", "function:toyama-gpu-guard")
    tag = {"StringEquals": {"aws:ResourceTag/ToyamaGpuGuard": "v1"}}
    control = [
        allow(["logs:CreateLogStream", "logs:PutLogEvents"], arn("Logs")),
        allow(["servicequotas:GetServiceQuota", "ec2:DescribeSubnets", "ec2:DescribeSecurityGroups",
               "ec2:DescribeVpcs", "ec2:DescribeNetworkInterfaces"], "*",
              {"StringEquals": {"aws:RequestedRegion": "ap-northeast-1"}}),
        allow(["events:DescribeRule", "events:ListTargetsByRule"], resource("events", "rule/toyama-gpu-guard")),
        allow("lambda:InvokeFunction", [guard, resource("lambda", "function:toyama-daily-forecast"),
                                        published]),
        allow(["cloudformation:CreateStack", "cloudformation:DescribeStacks"], stack),
        allow(["cloudformation:UpdateStack", "cloudformation:CancelUpdateStack", "cloudformation:DeleteStack"],
              stack, tag),
        allow(["lambda:CreateCapacityProvider", "lambda:GetCapacityProvider", "lambda:DeleteCapacityProvider",
               "lambda:ListFunctionVersionsByCapacityProvider", "lambda:CreateFunction", "lambda:GetFunction",
               "lambda:GetFunctionConfiguration", "lambda:ListTags", "lambda:TagResource", "lambda:UntagResource",
               "lambda:DeleteFunction"], [function, capacity],
              {"ForAnyValue:StringEquals": {"aws:CalledVia": "cloudformation.amazonaws.com"}}),
        # The managed-instance resource handler checks the auto-published version separately.
        allow(["lambda:GetFunction", "lambda:GetFunctionConfiguration"], published,
              {"ForAnyValue:StringEquals": {"aws:CalledVia": "cloudformation.amazonaws.com"}}),
        allow("lambda:PassCapacityProvider", capacity,
              {"ForAnyValue:StringEquals": {"aws:CalledVia": "cloudformation.amazonaws.com"}}),
        allow(["iam:PassRole"], [arn("Operator"), arn("Execution")],
              {"StringEquals": {"iam:PassedToService": "lambda.amazonaws.com"}}),
        allow(["ecr:GetRepositoryPolicy", "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"],
              resource("ecr", "repository/toyama-daily")),
        allow(["ecr:CreateRepository", "ecr:TagResource"], repo,
              {"StringEquals": {"aws:RequestTag/ToyamaGpuGuard": "v1"}}),
        allow("ecr:ListTagsForResource", repo),
        allow("ecr:DeleteRepository", repo, tag),
    ]
    code = Path(__file__).with_name("controller.py").read_text()
    return {"AWSTemplateFormatVersion": "2010-09-09", "Parameters": {
        "Image": {"Type": "String", "AllowedPattern":
                  r"[0-9]{12}\.dkr\.ecr\.ap-northeast-1\.amazonaws\.com/toyama-daily@sha256:[0-9a-f]{64}"},
        "Vpc": {"Type": "AWS::EC2::VPC::Id"}, "Subnets": {"Type": "List<AWS::EC2::Subnet::Id>"},
        "TimerState": {"Type": "String", "AllowedValues": ["ENABLED", "DISABLED"], "Default": "DISABLED"},
    }, "Resources": {
        "Operator": role("lambda", managed="arn:aws:iam::aws:policy/AWSLambdaManagedEC2ResourceOperator"),
        "Execution": role("lambda"),
        "Network": {"Type": "AWS::EC2::SecurityGroup", "Properties": {
            "GroupDescription": "Offline Toyama GPU inference", "VpcId": ref("Vpc"),
            "SecurityGroupEgress": [{"IpProtocol": "-1", "CidrIp": "127.0.0.1/32"}]}},
        "ControllerRole": role("lambda", control),
        "Logs": {"Type": "AWS::Logs::LogGroup", "Properties": {
            "LogGroupName": "/aws/lambda/toyama-daily-controller", "RetentionInDays": 7}},
        "Controller": {"Type": "AWS::Lambda::Function", "Properties": {
            "FunctionName": "toyama-daily-controller", "Role": arn("ControllerRole"), "Runtime": "python3.13",
            "Code": {"ZipFile": code}, "Handler": "index.handler", "MemorySize": 512, "Timeout": 480,
            "Environment": {"Variables": {
                "SUBNETS": {"Fn::Join": [",", ref("Subnets")]}, "NETWORK": ref("Network"),
                "EXECUTION": arn("Execution"), "OPERATOR": arn("Operator"), "GPU_IMAGE": ref("Image"),
                "GUARD_ARN": guard, "REPO_PREFIX": resource("ecr", "repository/"), "RUN_PREFIX": resource("states", "execution:toyama-daily-flow:")}}}},
        "StatesRole": role("states", [allow("lambda:InvokeFunction", arn("Controller"))],
                           {"StringEquals": {"aws:SourceAccount": ref("AWS::AccountId")}}),
        "Flow": {"Type": "AWS::StepFunctions::StateMachine", "Properties": {
            "StateMachineName": "toyama-daily-flow", "RoleArn": arn("StatesRole"),
            "StateMachineType": "STANDARD", "Definition": definition()}},
        "TimerRole": role("scheduler", [allow("states:StartExecution", ref("Flow"))], {"StringEquals": {
            "aws:SourceAccount": ref("AWS::AccountId"), "aws:SourceArn": resource("scheduler", "schedule-group/default")}}),
        "Timer": {"Type": "AWS::Scheduler::Schedule", "Properties": {
            "Name": "toyama-daily-gpu", "GroupName": "default", "State": ref("TimerState"),
            "ScheduleExpression": "cron(0 18 * * ? *)", "ScheduleExpressionTimezone": "Asia/Tokyo",
            "EndDate": "2027-01-08T14:59:59.000Z", "FlexibleTimeWindow": {"Mode": "OFF"},
            "Target": {"Arn": ref("Flow"), "RoleArn": arn("TimerRole"), "Input": "{}",
                       "RetryPolicy": {"MaximumEventAgeInSeconds": 600, "MaximumRetryAttempts": 0}}}},
    }}


if __name__ == "__main__":
    print(json.dumps(render()))
