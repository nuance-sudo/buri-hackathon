"""Independent expiry check for Toyama GPU trials. Deployed as an inline Lambda."""
import os
import re
from datetime import datetime, timezone

NAME = re.compile(r"toyama-gpu-[0-9a-f]{12}")
TRIAL_ID = re.compile(r"[0-9a-f]{32}")
DESCRIPTION = "One private Toyama Pulse GPU smoke test. Delete the stack after invocation."
TOPIC = "toyama-gpu-guard"
MINUTE = 60


def trial_id(tags):
    values = {item["Key"]: item["Value"] for item in tags}
    owner = values.get("TrialId", "")
    if values.get("ToyamaGpuGuard") == "v1" and TRIAL_ID.fullmatch(owner):
        return owner
    return None


def decision(stack, now):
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
    if age < (15 if started else 60) * MINUTE:
        if started and 10 * MINUTE <= age < 12 * MINUTE:
            return "warning"
        return None
    if status == "UPDATE_IN_PROGRESS":
        return "cancel"
    if status.endswith("_IN_PROGRESS"):
        return "stalled"
    return "delete"


def notify(sns, topic, name, message):
    sns.publish(TopicArn=topic, Subject="TOYAMA PULSE GPU / " + name,
                Message=f"東京 {name}\n{message}\nCloudFormation と Lambda 管理対象の EC2 の終了を確認してください。")


def inspect_stack(cfn, sns, topic, summary, now):
    name, ref = summary["StackName"], summary["StackId"]
    stack = cfn.describe_stacks(StackName=ref)["Stacks"][0]
    if not trial_id(stack.get("Tags", [])):
        return
    if (stack["StackId"] != ref or stack["StackName"] != name or stack.get("RoleARN")
            or stack.get("Description") != DESCRIPTION or stack.get("ParentId")):
        raise ValueError("Unexpected trial identity")
    action = decision(stack, now)
    if action == "warning":
        notify(sns, topic, name, "関数の追加開始から10分が経過しました。15分で自動撤収を開始します。")
    elif action == "stalled":
        # Report via the error alarm to avoid sending a new message on every tick.
        raise RuntimeError("Timed out waiting for CloudFormation")
    elif action == "cancel":
        cfn.cancel_update_stack(StackName=ref)
        notify(sns, topic, name, "期限超過のため更新の取消を要求しました。ロールバック後に削除を試みます。")
    elif action == "delete":
        cfn.delete_stack(StackName=ref)
        notify(sns, topic, name, "期限超過または試験失敗のため、試験スタックの削除を要求しました。")


def sweep(cfn, ecr, sns, topic, now):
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
                inspect_stack(cfn, sns, topic, item, now)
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
        return {"ready": ready(sns, topic) and healthy(boto3.client("cloudwatch")), "version": "1"}
    rule = f"arn:aws:events:{region}:{account}:rule/{TOPIC}"
    if (event.get("source") != "aws.events" or event.get("account") != account
            or event.get("region") != region or event.get("resources") != [rule]):
        raise ValueError("Expected the scheduled GPU guard rule")
    sweep(boto3.client("cloudformation"), boto3.client("ecr"), sns, topic, datetime.now(timezone.utc))
