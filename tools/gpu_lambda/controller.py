"""Step Functions worker for one guarded, bounded GPU allocation in Tokyo."""
import hashlib
import json
import os
from datetime import datetime, timedelta, timezone

REGION = "ap-northeast-1"
GUARD = "toyama-gpu-guard"
CPU = "toyama-daily-forecast"
JST = timezone(timedelta(hours=9))
DESCRIPTION = "One private Toyama Pulse GPU smoke test. Delete the stack after invocation."


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def template():
    # Retain the guard's stack identity. Only the capacity provider and function are temporary.
    return {
        "Description": DESCRIPTION,
        "Parameters": {"Image": {"Type": "String", "Default": ""}},
        "Conditions": {"Ready": {"Fn::Not": [{"Fn::Equals": [{"Ref": "Image"}, ""]}]}},
        "Resources": {
            "Capacity": {"Type": "AWS::Lambda::CapacityProvider", "Properties": {
                "CapacityProviderName": {"Ref": "AWS::StackName"},
                "VpcConfig": {"SubnetIds": os.environ["SUBNETS"].split(","),
                              "SecurityGroupIds": [os.environ["NETWORK"]]},
                "PermissionsConfig": {"CapacityProviderOperatorRoleArn": os.environ["OPERATOR"]},
                "InstanceRequirements": {"Architectures": ["x86_64"], "AllowedInstanceTypes": ["g6.xlarge"]}}},
            "Inference": {"Condition": "Ready", "Type": "AWS::Lambda::Function", "Properties": {
                "FunctionName": {"Ref": "AWS::StackName"}, "PackageType": "Image", "Architectures": ["x86_64"],
                "Role": os.environ["EXECUTION"], "Code": {"ImageUri": {"Ref": "Image"}},
                "MemorySize": 8192, "Timeout": 300, "EphemeralStorage": {"Size": 2048},
                "Environment": {"Variables": {"USER": "lambda", "HOME": "/tmp", "TRITON_CACHE_DIR": "/tmp/triton",
                                               "TORCHINDUCTOR_CACHE_DIR": "/tmp/torchinductor"}},
                "AcceleratorConfig": {"AcceleratorMemorySize": 24},
                "CapacityProviderConfig": {"LambdaManagedInstancesCapacityProviderConfig": {
                    "CapacityProviderArn": {"Fn::GetAtt": ["Capacity", "Arn"]},
                    "ExecutionEnvironmentMemoryGiBPerVCpu": 4, "PerExecutionEnvironmentMaxConcurrency": 1}}}},
        },
    }


def invoke(client, name, payload, **options):
    response = client.invoke(FunctionName=name, Payload=json.dumps(payload).encode(), **options)
    with response["Payload"] as data:
        value = json.load(data)
    if response.get("FunctionError"):
        raise RuntimeError(f"{name}: {value.get('errorType')} {str(value.get('errorMessage'))[:280]}")
    return value


def checks(api, client):
    quota = api("service-quotas").get_service_quota(ServiceCode="ec2", QuotaCode="L-DB2E81BA")["Quota"]["Value"]
    require(quota == 4, "Expected exactly four G/VT vCPUs")
    events = api("events")
    rule = events.describe_rule(Name=GUARD)
    require(rule["State"] == "ENABLED" and rule["ScheduleExpression"] == "rate(2 minutes)", "Guard disabled")
    targets = events.list_targets_by_rule(Rule=GUARD)["Targets"]
    require(any(row["Arn"] == os.environ["GUARD_ARN"] for row in targets), "Wrong guard target")
    ready = invoke(client, GUARD, {"action": "check"})
    require(ready.get("version") == "2" and ready.get("ready") is True, "GPU watchdog unavailable")


def remove_clock(ecr, name, owner):
    repo = os.environ["REPO_PREFIX"] + name
    try:
        tags = {t["Key"]: t["Value"] for t in ecr.list_tags_for_resource(resourceArn=repo)["tags"]}
        require(tags.get("TrialId") == owner and tags.get("ToyamaGpuGuard") == "v1", "Wrong clock owner")
        ecr.delete_repository(repositoryName=name, force=False)
    except ecr.exceptions.RepositoryNotFoundException:
        return


def execute(event, api, client, now):
    execution = event["execution"]
    require(execution.startswith(os.environ["RUN_PREFIX"]), "Wrong state machine")
    owner = hashlib.sha256(execution.encode()).hexdigest()[:32]
    name = "toyama-gpu-" + owner[:12]
    tags = [{"Key": "TrialId", "Value": owner}, {"Key": "ToyamaGpuGuard", "Value": "v1"}]
    cfn = api("cloudformation")
    ecr = api("ecr")
    phase = event["phase"]
    if phase != "cleanup":
        require("2026-12-13" <= now.date().isoformat() <= "2027-01-08" and 17 <= now.hour <= 22,
                "Outside the approved GPU window")
    if phase == "start":
        if invoke(client, CPU, {"action": "gpu-status"})["skip"]:
            return {"state": "already-issued"}
        checks(api, client)
        # This small empty repository stores only the existing watchdog's launch-clock tags.
        # All daily workloads use the same immutable, separately protected image digest.
        cfn.create_stack(StackName=name, TemplateBody=json.dumps(template()), Tags=tags, OnFailure="DELETE",
                         TimeoutInMinutes=12, ClientRequestToken=owner)
        ecr.create_repository(repositoryName=name, imageTagMutability="IMMUTABLE",
                              tags=tags)
        return {"state": "wait"}
    try:
        stack = cfn.describe_stacks(StackName=name)["Stacks"][0]
    except cfn.exceptions.ClientError as error:
        detail = error.response["Error"]
        if phase == "cleanup" and detail["Code"] == "ValidationError" and "does not exist" in detail["Message"]:
            remove_clock(ecr, name, owner)
            return {"state": "done"}
        raise
    require(stack["StackName"] == name and stack["Description"] == DESCRIPTION and not stack.get("RoleARN")
            and all(t in stack["Tags"] for t in tags), "Stack ownership changed")
    status, ref = stack["StackStatus"], stack["StackId"]
    if phase == "cleanup":
        if status == "UPDATE_IN_PROGRESS":
            cfn.cancel_update_stack(StackName=ref)
        elif status == "DELETE_COMPLETE":
            remove_clock(ecr, name, owner)
            return {"state": "done"}
        elif not status.endswith("_IN_PROGRESS"):
            cfn.delete_stack(StackName=ref)
        return {"state": "wait"}
    require(phase == "poll", "Unknown phase")
    require((now - stack["CreationTime"]).total_seconds() < 45 * 60, "GPU trial expired")
    if status == "CREATE_COMPLETE":
        checks(api, client)
        cfn.update_stack(StackName=ref, UsePreviousTemplate=True, Tags=tags,
                         Parameters=[{"ParameterKey": "Image", "ParameterValue": os.environ["GPU_IMAGE"]}])
        return {"state": "wait"}
    if status in ("CREATE_IN_PROGRESS", "UPDATE_IN_PROGRESS", "UPDATE_COMPLETE_CLEANUP_IN_PROGRESS"):
        return {"state": "wait"}
    require(status == "UPDATE_COMPLETE", f"GPU stack {status}")
    checks(api, client)
    prepared = invoke(client, CPU, {"action": "gpu-input"})
    if prepared.get("skip"):
        return {"state": "already-issued"}
    try:
        prediction = invoke(client, name, prepared["payload"], Qualifier="$LATEST.PUBLISHED")
    except (client.exceptions.TooManyRequestsException, client.exceptions.ResourceNotReadyException):
        return {"state": "wait"}
    saved = invoke(client, CPU, {"action": "gpu-save", "meta": prepared["meta"], "output": prediction})
    require(saved.get("committed") and saved.get("available", 0) > 0, "Missing GPU publication")
    return {"state": "published", "result": saved}


def handler(event, context):
    import boto3
    from botocore.config import Config
    require(os.environ["AWS_REGION"] == REGION, "Tokyo only")
    client = boto3.client("lambda", config=Config(read_timeout=330, retries={"total_max_attempts": 1}))
    return execute(event, boto3.client, client, datetime.now(JST))
