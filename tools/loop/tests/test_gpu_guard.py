"""Verify that the GPU guard releases its own expired trials without contacting AWS."""

import ast
from datetime import datetime, timedelta, timezone
from pathlib import Path
import sys
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from tools.gpu_lambda import guard


NOW = datetime(2026, 12, 13, 8, 0, tzinfo=timezone.utc)
ACCOUNT = "000000000000"
REGION = "ap-northeast-1"
NAME = "toyama-gpu-1234567890ab"
OTHER_NAME = "toyama-gpu-1234567890ac"
OWNER = "a" * 32
TOPIC = f"arn:aws:sns:{REGION}:{ACCOUNT}:toyama-gpu-guard"


def tags(owner=OWNER):
    return [{"Key": "TrialId", "Value": owner}, {"Key": "ToyamaGpuGuard", "Value": "v1"}]


def stack(status, *, name=NAME, age=30, updated=True, **overrides):
    data = {
        "StackName": name,
        "StackId": f"arn:aws:cloudformation:{REGION}:{ACCOUNT}:stack/{name}/trial",
        "StackStatus": status,
        "Description": guard.DESCRIPTION,
        "CreationTime": NOW - timedelta(minutes=max(age, 30)),
        "Tags": tags(),
    }
    if updated:
        data["LastUpdatedTime"] = NOW - timedelta(minutes=age)
    else:
        data["CreationTime"] = NOW - timedelta(minutes=age)
    return data | overrides


def repository(name=NAME, age=30):
    return {
        "repositoryName": name,
        "repositoryArn": f"arn:aws:ecr:{REGION}:{ACCOUNT}:repository/{name}",
        "createdAt": NOW - timedelta(minutes=age),
    }


def instance(age, *, name=NAME, state="running", **overrides):
    return {
        "LaunchTime": NOW - timedelta(minutes=age),
        "InstanceType": "g6.xlarge",
        "State": {"Name": state},
        "Operator": {"Principal": "scaler.lambda.amazonaws.com"},
        "Tags": [{
            "Key": "aws:lambda:capacity-provider",
            "Value": f"arn:aws:lambda:{REGION}:{ACCOUNT}:capacity-provider:{name}",
        }],
    } | overrides


def clients(stacks, repositories=(), instances=()):
    cfn, ecr, sns, ec2 = Mock(), Mock(), Mock(), Mock()
    cfn.get_paginator.return_value.paginate.return_value = [
        {"StackSummaries": []},
        {"StackSummaries": [{key: item[key] for key in ("StackName", "StackId", "StackStatus")}
                            for item in stacks]},
    ]
    by_id = {item["StackId"]: item for item in stacks}
    cfn.describe_stacks.side_effect = lambda *, StackName: {"Stacks": [by_id[StackName]]}
    ecr.get_paginator.return_value.paginate.return_value = [{"repositories": list(repositories)}]
    ecr.list_tags_for_resource.return_value = {"tags": tags()}
    ec2.get_paginator.return_value.paginate.return_value = [
        {"Reservations": []},
        {"Reservations": [{"Instances": list(instances)}]},
    ]
    return cfn, ecr, sns, ec2


@pytest.mark.parametrize(("status", "age", "updated", "gpu_age", "expected"), [
    ("CREATE_COMPLETE", 59, False, None, None),
    ("CREATE_COMPLETE", 60, False, None, "delete"),
    ("CREATE_IN_PROGRESS", 60, False, None, "stalled"),
    ("UPDATE_IN_PROGRESS", 10, True, None, None),
    ("UPDATE_IN_PROGRESS", 29.9, True, None, None),
    ("UPDATE_IN_PROGRESS", 30, True, None, "cancel"),
    ("UPDATE_COMPLETE", 30, True, None, "delete"),
    ("UPDATE_IN_PROGRESS", 21, True, 9, None),
    ("UPDATE_IN_PROGRESS", 21, True, 10, "warning"),
    ("UPDATE_IN_PROGRESS", 21, True, 11.9, "warning"),
    ("UPDATE_IN_PROGRESS", 21, True, 12, "warning"),
    ("UPDATE_IN_PROGRESS", 21, True, 14.9, "warning"),
    ("UPDATE_IN_PROGRESS", 21, True, 15, "cancel"),
    ("UPDATE_COMPLETE", 21, True, 15, "delete"),
    ("UPDATE_IN_PROGRESS", 34, True, 5, None),  # Acquired at minute 29.
    ("UPDATE_IN_PROGRESS", 34, True, 3, "cancel"),  # Acquired at minute 31.
    ("UPDATE_COMPLETE", 45, True, 1, "delete"),
    ("UPDATE_ROLLBACK_IN_PROGRESS", 45, True, None, "stalled"),
    ("UPDATE_ROLLBACK_COMPLETE", 1, True, None, "delete"),
    ("DELETE_FAILED", 1, True, None, "delete"),
    ("DELETE_COMPLETE", 99, True, None, None),
])
def test_expiry_decisions(status, age, updated, gpu_age, expected):
    launch = NOW - timedelta(minutes=gpu_age) if gpu_age is not None else None
    assert guard.decision(stack(status, age=age, updated=updated), NOW, launch) == expected


@pytest.mark.parametrize(("minutes_since_delete", "expected"), [(19, None), (20, "stalled")])
def test_deletion_timeout_uses_deletion_time(minutes_since_delete, expected):
    deleting = stack("DELETE_IN_PROGRESS", age=59,
                     DeletionTime=NOW - timedelta(minutes=minutes_since_delete))
    assert guard.decision(deleting, NOW) == expected


@pytest.mark.parametrize("candidate_tags", [
    [],
    [{"Key": "TrialId", "Value": OWNER}],
    tags("invalid"),
    [{"Key": "ToyamaGpuGuard", "Value": "v1"}],
    [{"Key": "TrialId", "Value": OWNER}, {"Key": "ToyamaGpuGuard", "Value": "v2"}],
])
def test_untagged_or_malformed_stack_is_ignored(candidate_tags):
    cfn, ecr, sns, ec2 = clients([stack("UPDATE_COMPLETE", Tags=candidate_tags)])
    guard.sweep(cfn, ecr, sns, TOPIC, NOW, ec2)
    cfn.delete_stack.assert_not_called()
    cfn.cancel_update_stack.assert_not_called()
    sns.publish.assert_not_called()


@pytest.mark.parametrize("identity_override", [
    {"RoleARN": f"arn:aws:iam::{ACCOUNT}:role/different-role"},
    {"ParentId": "different-parent"},
    {"Description": "Another workload"},
])
def test_unexpected_stack_identity_is_reported_without_delete(identity_override):
    cfn, ecr, sns, ec2 = clients([stack("UPDATE_COMPLETE", **identity_override)])
    with pytest.raises(RuntimeError, match=NAME):
        guard.sweep(cfn, ecr, sns, TOPIC, NOW, ec2)
    cfn.delete_stack.assert_not_called()
    cfn.cancel_update_stack.assert_not_called()


def test_unrelated_stack_name_is_never_described():
    cfn, ecr, sns, ec2 = clients([stack("UPDATE_COMPLETE", name="toyama-gpu-guard")])
    guard.sweep(cfn, ecr, sns, TOPIC, NOW, ec2)
    cfn.describe_stacks.assert_not_called()


def test_lifecycle_warns_cancels_and_deletes_only_after_rollback():
    warning = stack("UPDATE_IN_PROGRESS", age=21)
    cfn, ecr, sns, ec2 = clients([warning], instances=[instance(10)])
    guard.sweep(cfn, ecr, sns, TOPIC, NOW, ec2)
    sns.publish.assert_called_once()
    assert sns.publish.call_args.kwargs["TopicArn"] == TOPIC
    cfn.cancel_update_stack.assert_not_called()
    cfn.delete_stack.assert_not_called()

    pending = stack("UPDATE_IN_PROGRESS", age=21)
    cfn, ecr, sns, ec2 = clients([pending], instances=[instance(15)])
    guard.sweep(cfn, ecr, sns, TOPIC, NOW, ec2)
    cfn.cancel_update_stack.assert_called_once_with(StackName=pending["StackId"])
    cfn.delete_stack.assert_not_called()
    sns.publish.assert_called_once()

    rolled_back = stack("UPDATE_ROLLBACK_COMPLETE", age=16)
    cfn, ecr, sns, ec2 = clients([rolled_back])
    guard.sweep(cfn, ecr, sns, TOPIC, NOW, ec2)
    cfn.delete_stack.assert_called_once_with(StackName=rolled_back["StackId"])
    ec2.get_paginator.assert_not_called()
    ecr.list_tags_for_resource.assert_not_called()
    sns.publish.assert_called_once()


def test_live_trial_timing_does_not_warn_during_early_gpu_runtime():
    trial = stack("UPDATE_IN_PROGRESS", age=11.5)
    cfn, ecr, sns, ec2 = clients([trial], instances=[instance(4 + 52 / 60)])
    guard.sweep(cfn, ecr, sns, TOPIC, NOW, ec2)
    sns.publish.assert_not_called()
    cfn.cancel_update_stack.assert_not_called()
    ec2.get_paginator.assert_called_once_with("describe_instances")
    arguments = ec2.get_paginator.return_value.paginate.call_args.kwargs
    assert arguments["IncludeManagedResources"] is True
    filters = {item["Name"]: item["Values"] for item in arguments["Filters"]}
    assert filters["instance-type"] == ["g6.xlarge"]
    assert filters["tag:aws:lambda:capacity-provider"] == [
        f"arn:aws:lambda:{REGION}:{ACCOUNT}:capacity-provider:{NAME}",
    ]


@pytest.mark.parametrize("first_state", ["pending", "running", "shutting-down", "terminated"])
def test_uses_first_matching_gpu_even_if_replaced(first_state):
    trial = stack("UPDATE_IN_PROGRESS", age=25)
    first, replacement = instance(11, state=first_state), instance(4)
    cfn, ecr, sns, ec2 = clients([trial], instances=[replacement, first])
    guard.sweep(cfn, ecr, sns, TOPIC, NOW, ec2)
    sns.publish.assert_called_once()
    cfn.cancel_update_stack.assert_not_called()


@pytest.mark.parametrize("unrelated", [
    instance(22),
    instance(16, name=OTHER_NAME),
    instance(16, Tags=[]),
    instance(16, Operator={}),
    instance(16, Operator={"Principal": "other.amazonaws.com"}),
    instance(16, InstanceType="g6.2xlarge"),
])
def test_gpu_from_another_trial_does_not_trigger_cleanup(unrelated):
    trial = stack("UPDATE_IN_PROGRESS", age=21)
    cfn, ecr, sns, ec2 = clients([trial], instances=[unrelated, instance(3)])
    guard.sweep(cfn, ecr, sns, TOPIC, NOW, ec2)
    cfn.cancel_update_stack.assert_not_called()
    cfn.delete_stack.assert_not_called()
    sns.publish.assert_not_called()


@pytest.mark.parametrize(("age", "expired"), [(14.9, False), (15, True)])
def test_ec2_failure_uses_15_minute_fallback_and_is_reported(age, expired):
    trial = stack("UPDATE_IN_PROGRESS", age=age)
    cfn, ecr, sns, ec2 = clients([trial])
    ec2.get_paginator.return_value.paginate.side_effect = OSError("Synthetic EC2 error")
    with pytest.raises(RuntimeError, match=NAME) as result:
        guard.sweep(cfn, ecr, sns, TOPIC, NOW, ec2)
    if expired:
        cfn.cancel_update_stack.assert_called_once_with(StackName=trial["StackId"])
    else:
        cfn.cancel_update_stack.assert_not_called()
    assert "Synthetic EC2 error" not in str(result.value)


def test_warning_at_12_minutes_is_sent_once_and_first_launch_survives_replacement():
    trial = stack("UPDATE_IN_PROGRESS", age=20)
    first = instance(12)
    cfn, ecr, sns, ec2 = clients([trial], instances=[first])
    repo_arn = repository()["repositoryArn"]
    stored = {tag["Key"]: tag["Value"] for tag in tags()}

    def read_tags(*, resourceArn):
        assert resourceArn == repo_arn
        return {"tags": [{"Key": key, "Value": value} for key, value in stored.items()]}

    def store_tags(*, resourceArn, tags):
        assert resourceArn == repo_arn
        stored.update({tag["Key"]: tag["Value"] for tag in tags})

    ecr.list_tags_for_resource.side_effect = read_tags
    ecr.tag_resource.side_effect = store_tags
    guard.sweep(cfn, ecr, sns, TOPIC, NOW, ec2)
    sns.publish.assert_called_once()
    cfn.cancel_update_stack.assert_not_called()
    assert stored["ToyamaGpuLaunch"] == first["LaunchTime"].isoformat()
    assert stored["ToyamaGpuWarned"] == "1"

    # EC2 no longer reports the first instance. A younger replacement cannot reset the deadline.
    ec2.get_paginator.return_value.paginate.return_value = [
        {"Reservations": [{"Instances": [instance(1)]}]},
    ]
    guard.sweep(cfn, ecr, sns, TOPIC, NOW + timedelta(minutes=1), ec2)
    sns.publish.assert_called_once()
    cfn.cancel_update_stack.assert_not_called()
    assert stored["ToyamaGpuLaunch"] == first["LaunchTime"].isoformat()

    # At the deadline the GPU may no longer appear in the inventory at all.
    ec2.get_paginator.return_value.paginate.return_value = [{"Reservations": []}]
    guard.sweep(cfn, ecr, sns, TOPIC, NOW + timedelta(minutes=3), ec2)
    cfn.cancel_update_stack.assert_called_once_with(StackName=trial["StackId"])
    assert sns.publish.call_count == 2  # One warning and one cancellation notice.


def test_warning_is_not_marked_sent_when_sns_publish_fails():
    trial = stack("UPDATE_IN_PROGRESS", age=20)
    cfn, ecr, sns, ec2 = clients([trial], instances=[instance(12)])
    sns.publish.side_effect = OSError("Synthetic SNS error")
    with pytest.raises(RuntimeError, match=NAME):
        guard.sweep(cfn, ecr, sns, TOPIC, NOW, ec2)

    sns.publish.assert_called_once()
    cfn.cancel_update_stack.assert_not_called()
    written_keys = {tag["Key"] for call in ecr.tag_resource.call_args_list for tag in call.kwargs["tags"]}
    assert "ToyamaGpuLaunch" in written_keys
    assert "ToyamaGpuWarned" not in written_keys


@pytest.mark.parametrize("clock_failure", ["owner_mismatch", "ecr_error"])
@pytest.mark.parametrize(("age", "expired"), [(14.9, False), (15, True)])
def test_unreadable_trial_clock_uses_fallback_without_writing_tags(clock_failure, age, expired):
    trial = stack("UPDATE_IN_PROGRESS", age=age)
    cfn, ecr, sns, ec2 = clients([trial], instances=[instance(1)])
    if clock_failure == "owner_mismatch":
        ecr.list_tags_for_resource.return_value = {"tags": tags("b" * 32)}
    else:
        ecr.list_tags_for_resource.side_effect = OSError("Synthetic ECR tags error")
    with pytest.raises(RuntimeError, match=NAME):
        guard.sweep(cfn, ecr, sns, TOPIC, NOW, ec2)
    ecr.tag_resource.assert_not_called()
    if expired:
        cfn.cancel_update_stack.assert_called_once_with(StackName=trial["StackId"])
    else:
        cfn.cancel_update_stack.assert_not_called()


def test_45_minute_deadline_does_not_depend_on_inventory_or_ecr_clock_tags():
    trial = stack("UPDATE_IN_PROGRESS", age=45)
    cfn, ecr, sns, ec2 = clients([trial])
    ec2.get_paginator.side_effect = AssertionError("EC2 read at final deadline")
    guard.sweep(cfn, ecr, sns, TOPIC, NOW, ec2)
    ec2.get_paginator.assert_not_called()
    ecr.list_tags_for_resource.assert_not_called()
    ecr.tag_resource.assert_not_called()
    cfn.cancel_update_stack.assert_called_once_with(StackName=trial["StackId"])


@pytest.mark.parametrize(("status", "repo_age", "owner", "exists", "deletes_repo"), [
    ("DELETE_COMPLETE", 30, OWNER, True, True),
    ("DELETE_COMPLETE", 29, OWNER, True, False),
    ("DELETE_COMPLETE", 30, "b" * 32, True, False),
    ("DELETE_IN_PROGRESS", 30, OWNER, True, False),
    ("DELETE_COMPLETE", 30, OWNER, False, False),
])
def test_repository_removed_only_after_confirmed_matching_stack_deletion(
        status, repo_age, owner, exists, deletes_repo):
    candidate = stack(status, age=16, DeletionTime=NOW - timedelta(minutes=2))
    cfn, ecr, sns, ec2 = clients([candidate] if exists else [], [repository(age=repo_age)])
    ecr.list_tags_for_resource.return_value = {"tags": tags(owner)}
    guard.sweep(cfn, ecr, sns, TOPIC, NOW, ec2)
    if deletes_repo:
        ecr.delete_repository.assert_called_once_with(repositoryName=NAME, force=True)
    else:
        ecr.delete_repository.assert_not_called()
    cfn.delete_stack.assert_not_called()


def test_old_deleted_stack_does_not_authorize_repository_delete_when_name_reused():
    previous = stack("DELETE_COMPLETE")
    current = stack("UPDATE_COMPLETE", age=1, StackId=previous["StackId"] + "-new")
    cfn, ecr, sns, ec2 = clients([previous, current], [repository()])
    guard.sweep(cfn, ecr, sns, TOPIC, NOW, ec2)
    ecr.delete_repository.assert_not_called()


def test_expired_stack_is_released_even_when_ecr_listing_fails():
    expired = stack("UPDATE_COMPLETE")
    cfn, ecr, sns, ec2 = clients([expired])
    ecr.get_paginator.return_value.paginate.side_effect = OSError("Synthetic ECR error")
    with pytest.raises(OSError, match="Synthetic ECR error"):
        guard.sweep(cfn, ecr, sns, TOPIC, NOW, ec2)
    cfn.delete_stack.assert_called_once_with(StackName=expired["StackId"])
    ecr.delete_repository.assert_not_called()


def test_stalled_stack_does_not_prevent_cleanup_for_other_stack():
    stalled = stack("DELETE_IN_PROGRESS", DeletionTime=NOW - timedelta(minutes=21))
    expired = stack("UPDATE_COMPLETE", name=OTHER_NAME)
    cfn, ecr, sns, ec2 = clients([stalled, expired])
    with pytest.raises(RuntimeError, match=NAME):
        guard.sweep(cfn, ecr, sns, TOPIC, NOW, ec2)
    cfn.delete_stack.assert_called_once_with(StackName=expired["StackId"])


def test_failures_include_other_stacks_without_exposing_raw_api_messages():
    stalled = stack("DELETE_IN_PROGRESS", DeletionTime=NOW - timedelta(minutes=21))
    expired = stack("UPDATE_COMPLETE", name=OTHER_NAME)
    cfn, ecr, sns, ec2 = clients([stalled, expired])
    sns.publish.side_effect = OSError("Synthetic SNS error")
    with pytest.raises(RuntimeError) as result:
        guard.sweep(cfn, ecr, sns, TOPIC, NOW, ec2)
    assert NAME in str(result.value)
    assert OTHER_NAME in str(result.value)
    assert "Synthetic SNS error" not in str(result.value)
    cfn.delete_stack.assert_called_once_with(StackName=expired["StackId"])


@pytest.mark.parametrize(("protocol", "subscription_arn", "expected"), [
    ("email", "PendingConfirmation", False),
    ("email", TOPIC + ":1234", True),
    ("email", TOPIC + "-other:1234", False),
    ("https", TOPIC + ":1234", False),
])
def test_only_confirmed_topic_email_subscription_is_ready(protocol, subscription_arn, expected):
    sns = Mock()
    sns.get_paginator.return_value.paginate.return_value = [
        {"Subscriptions": []},
        {"Subscriptions": [{"Protocol": protocol, "SubscriptionArn": subscription_arn}]},
    ]
    assert guard.ready(sns, TOPIC) is expected
    sns.get_paginator.assert_called_once_with("list_subscriptions_by_topic")


@pytest.mark.parametrize("field", ["source", "account", "region", "resources"])
def test_handler_rejects_event_outside_expected_schedule(field, monkeypatch):
    boto3 = Mock()
    monkeypatch.setitem(sys.modules, "boto3", boto3)
    monkeypatch.setenv("AWS_REGION", REGION)
    monkeypatch.setenv("TOPIC_ARN", TOPIC)
    context = SimpleNamespace(invoked_function_arn=f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:{guard.TOPIC}")
    event = {
        "source": "aws.events",
        "account": ACCOUNT,
        "region": REGION,
        "resources": [f"arn:aws:events:{REGION}:{ACCOUNT}:rule/{guard.TOPIC}"],
    }
    event[field] = "different"
    with pytest.raises(ValueError, match="scheduled"):
        guard.handler(event, context)
    assert {call.args[0] for call in boto3.client.call_args_list} <= {"sns"}


@pytest.mark.parametrize("problem", [
    None, "absent", "ALARM", "INSUFFICIENT_DATA", "disabled", "wrong_topic", "no_ec2_access",
])
def test_preflight_requires_both_alarms_and_a_confirmed_email(monkeypatch, problem):
    sdk = Mock()
    monkeypatch.setitem(sys.modules, "boto3", sdk)
    monkeypatch.setenv("AWS_REGION", REGION)
    monkeypatch.setenv("TOPIC_ARN", TOPIC)
    context = SimpleNamespace(invoked_function_arn=f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:{guard.TOPIC}")
    alarms = [{"AlarmName": guard.TOPIC + suffix, "StateValue": "OK",
               "ActionsEnabled": True, "AlarmActions": [TOPIC]} for suffix in ("-heartbeat", "-errors")]
    if problem == "absent":
        alarms.pop()
    elif problem in ("ALARM", "INSUFFICIENT_DATA"):
        alarms[0]["StateValue"] = problem
    elif problem == "disabled":
        alarms[0]["ActionsEnabled"] = False
    elif problem == "wrong_topic":
        alarms[0]["AlarmActions"] = [TOPIC + "-different"]
    cloudwatch, sns, ec2 = Mock(), Mock(), Mock()
    sdk.client.side_effect = {"cloudwatch": cloudwatch, "sns": sns, "ec2": ec2}.__getitem__
    monkeypatch.setattr(guard, "inventory_client", sdk.client)
    cloudwatch.describe_alarms.return_value = {"MetricAlarms": alarms}
    sns.get_paginator.return_value.paginate.return_value = [
        {"Subscriptions": [{"Protocol": "email", "SubscriptionArn": TOPIC + ":1234"}]}
    ]
    ec2.get_paginator.return_value.paginate.return_value = [{"Reservations": []}]
    if problem == "no_ec2_access":
        ec2.get_paginator.return_value.paginate.side_effect = OSError("Synthetic EC2 denial")
        with pytest.raises(OSError, match="Synthetic EC2 denial"):
            guard.handler({"action": "check"}, context)
        return
    assert guard.handler({"action": "check"}, context) == {"ready": problem is None, "version": "2"}
    assert {call.args[0] for call in sdk.client.call_args_list} == {"cloudwatch", "sns", "ec2"}


def test_template_packages_guard_and_monitors_scheduled_delivery():
    from tools.gpu_lambda import guard_template
    from textwrap import dedent
    template = guard_template.render()
    source = template.split("ZipFile: |\n", 1)[1].split("\n  Schedule:", 1)[0]
    assert source.isascii()
    original = Path(guard.__file__).read_text()
    assert ast.dump(ast.parse(dedent(source))) == ast.dump(ast.parse(original))
    assert "MetricName: SuccessfulInvocationAttempts" in template
    assert "ScheduleExpression: rate(2 minutes)" in template
    assert "ec2:TerminateInstances" not in template
    assert guard.DESCRIPTION in Path(guard.__file__).with_name("smoke.yaml").read_text()
