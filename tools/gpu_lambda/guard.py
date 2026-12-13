"""Independent expiry check for Toyama GPU trials. Deployed as an inline Lambda."""
import os
import re
from datetime import datetime, timezone

NAME = re.compile(r"toyama-gpu-[0-9a-f]{12}")
TRIAL_ID = re.compile(r"[0-9a-f]{32}")
DESCRIPTION = "One private Toyama Pulse GPU smoke test. Delete the stack after invocation."
TOPIC = "toyama-gpu-guard"
MINUTE = 60
WAIT_LIMIT = 30 * MINUTE
WARNING = 10 * MINUTE
GPU_LIMIT = 15 * MINUTE
TOTAL_LIMIT = 45 * MINUTE
PROVIDER_TAG = "aws:lambda:capacity-provider"


def trial_id(tags):
    values = {item["Key"]: item["Value"] for item in tags}
    owner = values.get("TrialId", "")
    if values.get("ToyamaGpuGuard") == "v1" and TRIAL_ID.fullmatch(owner):
        return owner
    return None


def first_launch(ec2, account, name, started):
    """Keep the earliest allocation, including a recently replaced instance."""
    provider = f"arn:aws:lambda:ap-northeast-1:{account}:capacity-provider:{name}"
    pages = ec2.get_paginator("describe_instances").paginate(
        IncludeManagedResources=True,
        Filters=[{"Name": "instance-type", "Values": ["g6.xlarge"]},
                 {"Name": f"tag:{PROVIDER_TAG}", "Values": [provider]}],
    )
    launches = []
    for page in pages:
        for reservation in page["Reservations"]:
            for instance in reservation["Instances"]:
                tags = {tag["Key"]: tag["Value"] for tag in instance.get("Tags", [])}
                if (tags.get(PROVIDER_TAG) == provider and instance["InstanceType"] == "g6.xlarge"
                        and instance.get("Operator", {}).get("Principal") == "scaler.lambda.amazonaws.com"
                        and instance["LaunchTime"] >= started):
                    launches.append(instance["LaunchTime"])
    return min(launches, default=None)


def decision(stack, now, launch=None):
    """Use server timestamps. Image upload precedes the update and has its own limit."""
    status = stack["StackStatus"]
    if status == "DELETE_COMPLETE":
        return None
    if status == "DELETE_IN_PROGRESS":
        started = stack.get("DeletionTime", stack.get("LastUpdatedTime", stack["CreationTime"]))
        return "stalled" if (now - started).total_seconds() >= 20 * MINUTE else None
    started = stack.get("LastUpdatedTime")
    age = (now - (started or stack["CreationTime"])).total_seconds()
    if status.endswith("_FAILED") or status in ("UPDATE_ROLLBACK_COMPLETE", "ROLLBACK_COMPLETE"):
        return "delete"
    if not started:
        if age < 60 * MINUTE:
            return None
    elif age < TOTAL_LIMIT:
        if launch is None:
            if age < WAIT_LIMIT:
                return None
        elif (launch - started).total_seconds() < WAIT_LIMIT:
            gpu_age = (now - launch).total_seconds()
            if gpu_age < GPU_LIMIT:
                return "warning" if gpu_age >= WARNING else None
    if status == "UPDATE_IN_PROGRESS":
        return "cancel"
    if status.endswith("_IN_PROGRESS"):
        return "stalled"
    return "delete"


def notify(sns, topic, name, message):
    sns.publish(TopicArn=topic, Subject="TOYAMA PULSE GPU / " + name,
                Message=f"東京 {name}\n{message}\nCloudFormation と Lambda 管理対象の EC2 の終了を確認してください。")


def inventory_client(service):
    # Leave time for CloudFormation cleanup if inventory reads time out.
    import boto3
    from botocore.config import Config

    return boto3.client(service, config=Config(connect_timeout=2, read_timeout=4,
                                                retries={"total_max_attempts": 2}))


def trial_clock(ecr, ec2, account, stack, now):
    """Remember the earliest observed launch even after EC2 forgets terminated instances."""
    name, started = stack["StackName"], stack["LastUpdatedTime"]
    repo = f"arn:aws:ecr:ap-northeast-1:{account}:repository/{name}"
    tags = ecr.list_tags_for_resource(resourceArn=repo)["tags"]
    if trial_id(tags) != trial_id(stack["Tags"]):
        raise ValueError("Trial repository ownership mismatch")
    values = {tag["Key"]: tag["Value"] for tag in tags}
    stored = values.get("ToyamaGpuLaunch")
    if stored:
        launch = datetime.fromisoformat(stored)
        if not started <= launch <= now:
            raise ValueError("Invalid saved launch time")
    else:
        launch = first_launch(ec2, account, name, started)
        if launch:
            ecr.tag_resource(resourceArn=repo, tags=[{"Key": "ToyamaGpuLaunch", "Value": launch.isoformat()}])
    return launch, repo, values.get("ToyamaGpuWarned") == "1"


def inspect_stack(cfn, sns, topic, summary, now, ec2, ecr):
    name, ref = summary["StackName"], summary["StackId"]
    stack = cfn.describe_stacks(StackName=ref)["Stacks"][0]
    if not trial_id(stack.get("Tags", [])):
        return
    if (stack["StackId"] != ref or stack["StackName"] != name or stack.get("RoleARN")
            or stack.get("Description") != DESCRIPTION or stack.get("ParentId")):
        raise ValueError("Unexpected trial identity")
    started = stack.get("LastUpdatedTime")
    launch = None
    lookup_failed = False
    warned = False
    if (started and stack["StackStatus"] in ("UPDATE_IN_PROGRESS", "UPDATE_COMPLETE",
                                              "UPDATE_COMPLETE_CLEANUP_IN_PROGRESS")
            and (now - started).total_seconds() < TOTAL_LIMIT):
        try:
            launch, repo, warned = trial_clock(ecr, ec2, topic.split(":")[4], stack, now)
        except Exception:
            # An unreadable trial clock must not grant an extra 30 minutes.
            lookup_failed = True
            launch = started
    action = decision(stack, now, launch)
    if action == "warning" and not lookup_failed and not warned:
        notify(sns, topic, name, "GPUの起動から10分が経過しました。起動から15分で自動撤収を開始します。")
        ecr.tag_resource(resourceArn=repo, tags=[{"Key": "ToyamaGpuWarned", "Value": "1"}])
    elif action == "stalled":
        # Report via the error alarm to avoid sending a new message on every tick.
        raise RuntimeError("Timed out waiting for CloudFormation")
    elif action == "cancel":
        cfn.cancel_update_stack(StackName=ref)
        notify(sns, topic, name, "期限超過のため更新の取消を要求しました。ロールバック後に削除を試みます。")
    elif action == "delete":
        cfn.delete_stack(StackName=ref)
        notify(sns, topic, name, "期限超過または試験失敗のため、試験スタックの削除を要求しました。")
    if lookup_failed:
        raise RuntimeError("GPU inventory unavailable")


def sweep(cfn, ecr, sns, topic, now, ec2):
    failures = []
    # Reconcile repositories only against a known, deleted stack with the same owner.
    # Never infer successful stack deletion from an API error or a missing page.
    active = set()
    deleted = []
    for page in cfn.get_paginator("list_stacks").paginate():
        for item in page["StackSummaries"]:
            name = item["StackName"]
            if not NAME.fullmatch(name):
                continue
            if item["StackStatus"] == "DELETE_COMPLETE":
                deleted.append(item)
                continue
            active.add(name)
            try:
                inspect_stack(cfn, sns, topic, item, now, ec2, ecr)
            except Exception as exc:
                failures.append((name, type(exc).__name__))
    repos = {}
    for page in ecr.get_paginator("describe_repositories").paginate():
        for repo in page["repositories"]:
            name = repo["repositoryName"]
            if NAME.fullmatch(name) and (now - repo["createdAt"]).total_seconds() >= 30 * MINUTE:
                repos[name] = repo["repositoryArn"]
    for item in deleted:
        name = item["StackName"]
        if name in active or name not in repos:
            continue
        try:
            stack = cfn.describe_stacks(StackName=item["StackId"])["Stacks"][0]
            owner = trial_id(stack.get("Tags", []))
            if (not owner or stack["StackStatus"] != "DELETE_COMPLETE" or stack.get("RoleARN")
                    or stack["StackId"] != item["StackId"] or stack["StackName"] != name
                    or stack.get("Description") != DESCRIPTION):
                continue
            tags = ecr.list_tags_for_resource(resourceArn=repos[name])["tags"]
            if trial_id(tags) == owner:
                ecr.delete_repository(repositoryName=name, force=True)
                repos.pop(name)
        except Exception as exc:
            failures.append((name, type(exc).__name__))
    if failures:
        raise RuntimeError(f"GPU guard requires attention: {failures}")


def ready(sns, topic):
    for page in sns.get_paginator("list_subscriptions_by_topic").paginate(TopicArn=topic):
        if any(sub["Protocol"] == "email" and sub["SubscriptionArn"].startswith(topic + ":")
               for sub in page["Subscriptions"]):
            return True
    return False


def healthy(cloudwatch):
    expected = {TOPIC + "-errors", TOPIC + "-heartbeat"}
    result = cloudwatch.describe_alarms(AlarmNames=sorted(expected))
    return {a["AlarmName"] for a in result["MetricAlarms"]
            if a["StateValue"] == "OK" and a["ActionsEnabled"]
            and os.environ["TOPIC_ARN"] in a["AlarmActions"]} == expected


def handler(event, context):
    import boto3

    region = os.environ["AWS_REGION"]
    account = context.invoked_function_arn.split(":")[4]
    topic = f"arn:aws:sns:ap-northeast-1:{account}:{TOPIC}"
    if region != "ap-northeast-1" or os.environ["TOPIC_ARN"] != topic:
        raise ValueError("Wrong GPU guard destination")
    sns = boto3.client("sns")
    if event == {"action": "check"}:
        # Verify managed-resource visibility support in the actual Lambda SDK and role.
        first_launch(inventory_client("ec2"), account, "toyama-gpu-probe", datetime.now(timezone.utc))
        return {"ready": ready(sns, topic) and healthy(boto3.client("cloudwatch")), "version": "2"}
    rule = f"arn:aws:events:{region}:{account}:rule/{TOPIC}"
    if (event.get("source") != "aws.events" or event.get("account") != account
            or event.get("region") != region or event.get("resources") != [rule]):
        raise ValueError("Expected the scheduled GPU guard rule")
    sweep(boto3.client("cloudformation"), inventory_client("ecr"), sns, topic, datetime.now(timezone.utc),
          inventory_client("ec2"))
