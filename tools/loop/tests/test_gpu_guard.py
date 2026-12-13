"""Verify that the GPU guard releases its own expired trials without contacting AWS."""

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


def stack(status, *, name=NAME, age=15, updated=True, **overrides):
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


def clients(stacks, repositories=()):
    cfn, ecr, sns = Mock(), Mock(), Mock()
    cfn.get_paginator.return_value.paginate.return_value = [
        {"StackSummaries": []},
        {"StackSummaries": [{key: item[key] for key in ("StackName", "StackId", "StackStatus")}
                            for item in stacks]},
    ]
    by_id = {item["StackId"]: item for item in stacks}
    cfn.describe_stacks.side_effect = lambda *, StackName: {"Stacks": [by_id[StackName]]}
    ecr.get_paginator.return_value.paginate.return_value = [{"repositories": list(repositories)}]
    ecr.list_tags_for_resource.return_value = {"tags": tags()}
    return cfn, ecr, sns


@pytest.mark.parametrize(("status", "age", "updated", "expected"), [
    ("CREATE_COMPLETE", 59, False, None),
    ("CREATE_COMPLETE", 60, False, "delete"),
    ("CREATE_IN_PROGRESS", 60, False, "stalled"),
    ("UPDATE_IN_PROGRESS", 9, True, None),
    ("UPDATE_IN_PROGRESS", 10, True, "warning"),
    ("UPDATE_IN_PROGRESS", 12, True, None),
    ("UPDATE_IN_PROGRESS", 15, True, "cancel"),
    ("UPDATE_COMPLETE", 15, True, "delete"),
    ("UPDATE_ROLLBACK_IN_PROGRESS", 15, True, "stalled"),
    ("UPDATE_ROLLBACK_COMPLETE", 1, True, "delete"),
    ("DELETE_FAILED", 1, True, "delete"),
    ("DELETE_COMPLETE", 99, True, None),
])
def test_expiry_decisions(status, age, updated, expected):
    assert guard.decision(stack(status, age=age, updated=updated), NOW) == expected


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
    cfn, ecr, sns = clients([stack("UPDATE_COMPLETE", Tags=candidate_tags)])
    guard.sweep(cfn, ecr, sns, TOPIC, NOW)
    cfn.delete_stack.assert_not_called()
    cfn.cancel_update_stack.assert_not_called()
    sns.publish.assert_not_called()


@pytest.mark.parametrize("identity_override", [
    {"RoleARN": f"arn:aws:iam::{ACCOUNT}:role/different-role"},
    {"ParentId": "different-parent"},
    {"Description": "Another workload"},
])
def test_unexpected_stack_identity_is_reported_without_delete(identity_override):
    cfn, ecr, sns = clients([stack("UPDATE_COMPLETE", **identity_override)])
    with pytest.raises(RuntimeError, match=NAME):
        guard.sweep(cfn, ecr, sns, TOPIC, NOW)
    cfn.delete_stack.assert_not_called()
    cfn.cancel_update_stack.assert_not_called()


def test_unrelated_stack_name_is_never_described():
    cfn, ecr, sns = clients([stack("UPDATE_COMPLETE", name="toyama-gpu-guard")])
    guard.sweep(cfn, ecr, sns, TOPIC, NOW)
    cfn.describe_stacks.assert_not_called()


def test_lifecycle_warns_cancels_and_deletes_only_after_rollback():
    warning = stack("UPDATE_IN_PROGRESS", age=10)
    cfn, ecr, sns = clients([warning])
    guard.sweep(cfn, ecr, sns, TOPIC, NOW)
    sns.publish.assert_called_once()
    assert sns.publish.call_args.kwargs["TopicArn"] == TOPIC
    cfn.cancel_update_stack.assert_not_called()
    cfn.delete_stack.assert_not_called()

    pending = stack("UPDATE_IN_PROGRESS", age=15)
    cfn, ecr, sns = clients([pending])
    guard.sweep(cfn, ecr, sns, TOPIC, NOW)
    cfn.cancel_update_stack.assert_called_once_with(StackName=pending["StackId"])
    cfn.delete_stack.assert_not_called()
    sns.publish.assert_called_once()

    rolled_back = stack("UPDATE_ROLLBACK_COMPLETE", age=16)
    cfn, ecr, sns = clients([rolled_back])
    guard.sweep(cfn, ecr, sns, TOPIC, NOW)
    cfn.delete_stack.assert_called_once_with(StackName=rolled_back["StackId"])
    sns.publish.assert_called_once()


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
    cfn, ecr, sns = clients([candidate] if exists else [], [repository(age=repo_age)])
    ecr.list_tags_for_resource.return_value = {"tags": tags(owner)}
    guard.sweep(cfn, ecr, sns, TOPIC, NOW)
    if deletes_repo:
        ecr.delete_repository.assert_called_once_with(repositoryName=NAME, force=True)
    else:
        ecr.delete_repository.assert_not_called()
    cfn.delete_stack.assert_not_called()


def test_old_deleted_stack_does_not_authorize_repository_delete_when_name_reused():
    previous = stack("DELETE_COMPLETE")
    current = stack("UPDATE_COMPLETE", age=1, StackId=previous["StackId"] + "-new")
    cfn, ecr, sns = clients([previous, current], [repository()])
    guard.sweep(cfn, ecr, sns, TOPIC, NOW)
    ecr.delete_repository.assert_not_called()


def test_expired_stack_is_released_even_when_ecr_listing_fails():
    expired = stack("UPDATE_COMPLETE")
    cfn, ecr, sns = clients([expired])
    ecr.get_paginator.return_value.paginate.side_effect = OSError("Synthetic ECR error")
    with pytest.raises(OSError, match="Synthetic ECR error"):
        guard.sweep(cfn, ecr, sns, TOPIC, NOW)
    cfn.delete_stack.assert_called_once_with(StackName=expired["StackId"])
    ecr.delete_repository.assert_not_called()


def test_stalled_stack_does_not_prevent_cleanup_for_other_stack():
    stalled = stack("DELETE_IN_PROGRESS", DeletionTime=NOW - timedelta(minutes=21))
    expired = stack("UPDATE_COMPLETE", name=OTHER_NAME)
    cfn, ecr, sns = clients([stalled, expired])
    with pytest.raises(RuntimeError, match=NAME):
        guard.sweep(cfn, ecr, sns, TOPIC, NOW)
    cfn.delete_stack.assert_called_once_with(StackName=expired["StackId"])



def test_failures_include_other_stacks_without_exposing_raw_api_messages():
    stalled = stack("DELETE_IN_PROGRESS", DeletionTime=NOW - timedelta(minutes=21))
    expired = stack("UPDATE_COMPLETE", name=OTHER_NAME)
    cfn, ecr, sns = clients([stalled, expired])
    sns.publish.side_effect = OSError("Synthetic SNS error")
    with pytest.raises(RuntimeError) as result:
        guard.sweep(cfn, ecr, sns, TOPIC, NOW)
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


@pytest.mark.parametrize("problem", [None, "absent", "ALARM", "INSUFFICIENT_DATA", "disabled", "wrong_topic"])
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
    sdk.client.return_value.describe_alarms.return_value = {"MetricAlarms": alarms}
    sdk.client.return_value.get_paginator.return_value.paginate.return_value = [
        {"Subscriptions": [{"Protocol": "email", "SubscriptionArn": TOPIC + ":1234"}]}
    ]
    assert guard.handler({"action": "check"}, context) == {"ready": problem is None, "version": "1"}
    assert {call.args[0] for call in sdk.client.call_args_list} == {"cloudwatch", "sns"}


def test_template_packages_guard_and_monitors_scheduled_delivery():
    from tools.gpu_lambda import guard_template
    from textwrap import dedent
    template = guard_template.render()
    source = template.split("ZipFile: |\n", 1)[1].split("\n  Schedule:", 1)[0]
    assert dedent(source).strip() == Path(guard.__file__).read_text().strip()
    assert "MetricName: SuccessfulInvocationAttempts" in template
    assert "ScheduleExpression: rate(2 minutes)" in template
    assert "ec2:TerminateInstances" not in template
    assert guard.DESCRIPTION in Path(guard.__file__).with_name("smoke.yaml").read_text()
