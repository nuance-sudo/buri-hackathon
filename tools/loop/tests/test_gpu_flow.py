"""Exercise the daily GPU workflow with deterministic, offline inputs."""

from datetime import datetime, timedelta
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import runpy
import sys
from types import SimpleNamespace
from unittest.mock import Mock, call

import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

from tools.forecast import event_labels
from tools.gpu_lambda import controller, flow_template


ACCOUNT = "000000000000"
REGION = "ap-northeast-1"
EXECUTION_PREFIX = f"arn:aws:states:{REGION}:{ACCOUNT}:execution:toyama-daily-flow:"
EXECUTION = EXECUTION_PREFIX + "test"
OWNER = sha256(EXECUTION.encode()).hexdigest()[:32]
NAME = "toyama-gpu-" + OWNER[:12]
NOW = datetime(2026, 12, 13, 18, tzinfo=controller.JST)
STACK_ID = f"arn:aws:cloudformation:{REGION}:{ACCOUNT}:stack/{NAME}/trial"
REPO_PREFIX = f"arn:aws:ecr:{REGION}:{ACCOUNT}:repository/"
IMAGE = f"{ACCOUNT}.dkr.ecr.{REGION}.amazonaws.com/toyama-daily@sha256:" + "a" * 64
GUARD_ARN = f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:{controller.GUARD}"
TAGS = [{"Key": "TrialId", "Value": OWNER}, {"Key": "ToyamaGpuGuard", "Value": "v1"}]


class StackError(Exception):
    def __init__(self, code, message):
        self.response = {"Error": {"Code": code, "Message": message}}


class MissingRepository(Exception):
    pass


class GpuBusy(Exception):
    pass


@pytest.fixture
def trial(monkeypatch):
    for key, value in {
        "NETWORK": "sg-0123456789abcdef0", "SUBNETS": "subnet-aaaaaaaa,subnet-bbbbbbbb",
        "OPERATOR": f"arn:aws:iam::{ACCOUNT}:role/gpu-operator",
        "EXECUTION": f"arn:aws:iam::{ACCOUNT}:role/gpu-execution",
        "REPO_PREFIX": REPO_PREFIX, "RUN_PREFIX": EXECUTION_PREFIX,
        "GPU_IMAGE": IMAGE, "GUARD_ARN": GUARD_ARN,
    }.items():
        monkeypatch.setenv(key, value)
    services = {name: Mock() for name in ("cloudformation", "ecr", "service-quotas", "events")}
    cfn, ecr, quotas, events = services.values()
    cfn.exceptions.ClientError = StackError
    ecr.exceptions.RepositoryNotFoundException = MissingRepository
    client = Mock()
    client.exceptions.TooManyRequestsException = GpuBusy
    client.exceptions.ResourceNotReadyException = BlockingIOError
    quotas.get_service_quota.return_value = {"Quota": {"Value": 4}}
    events.describe_rule.return_value = {"State": "ENABLED", "ScheduleExpression": "rate(2 minutes)"}
    events.list_targets_by_rule.return_value = {"Targets": [{"Arn": GUARD_ARN}]}
    stack = {
        "StackName": NAME, "StackId": STACK_ID, "Description": controller.DESCRIPTION,
        "StackStatus": "UPDATE_COMPLETE", "CreationTime": NOW - timedelta(minutes=5),
        "Tags": TAGS,
    }
    cfn.describe_stacks.return_value = {"Stacks": [stack]}
    ecr.list_tags_for_resource.return_value = {"tags": TAGS}

    def phase(value, now=NOW, execution=EXECUTION):
        return controller.execute({"phase": value, "execution": execution}, services.__getitem__, client, now)

    return SimpleNamespace(phase=phase, client=client, stack=stack, cfn=cfn, ecr=ecr, quotas=quotas, events=events)


def invokes(trial, *responses):
    trial.client.invoke.side_effect = [
        output if isinstance(output, Exception) else {"Payload": BytesIO(json.dumps(output).encode())}
        for output in responses
    ]


def request(trial, *arguments):
    return [
        {"name": entry.kwargs["FunctionName"], "payload": json.loads(entry.kwargs["Payload"]),
         **{k: v for k, v in entry.kwargs.items() if k not in {"FunctionName", "Payload"}}}
        for entry in trial.client.invoke.call_args_list
    ] == list(arguments)


def test_already_issued_bypasses_allocation_and_guard(trial):
    invokes(trial, {"skip": True})
    assert trial.phase("start") == {"state": "already-issued"}
    assert request(trial, {"name": controller.CPU, "payload": {"action": "gpu-status"}})
    trial.quotas.get_service_quota.assert_not_called()
    trial.cfn.create_stack.assert_not_called()
    trial.ecr.create_repository.assert_not_called()


@pytest.mark.parametrize("changed", ["quota", "disabled", "target", "readiness"])
def test_guard_preflight_blocks_allocation(trial, changed):
    invokes(trial, {"skip": False}, {"version": "2", "ready": changed != "readiness"})
    if changed == "quota":
        trial.quotas.get_service_quota.return_value = {"Quota": {"Value": 8}}
    if changed == "disabled":
        trial.events.describe_rule.return_value["State"] = "DISABLED"
    if changed == "target":
        trial.events.list_targets_by_rule.return_value = {"Targets": [{"Arn": GUARD_ARN + "-other"}]}
    with pytest.raises(ValueError, match="quota|vCPUs|Guard disabled|Wrong guard target|watchdog"):
        trial.phase("start")
    trial.cfn.create_stack.assert_not_called()
    trial.ecr.create_repository.assert_not_called()


def test_allocate_then_attach_the_fixed_image(trial):
    invokes(trial, {"skip": False}, {"ready": True, "version": "2"}, {"ready": True, "version": "2"})
    assert trial.phase("start") == {"state": "wait"}
    started = trial.cfn.create_stack.call_args.kwargs
    assert started["StackName"] == NAME and started["Tags"] == TAGS
    assert started["OnFailure"] == "DELETE" and started["ClientRequestToken"] == OWNER
    template = json.loads(started["TemplateBody"])
    assert template["Parameters"]["Image"]["Default"] == ""
    assert template["Resources"]["Inference"]["Condition"] == "Ready"
    assert template["Resources"]["Capacity"]["Properties"]["InstanceRequirements"]["AllowedInstanceTypes"] == ["g6.xlarge"]
    trial.ecr.create_repository.assert_called_once_with(repositoryName=NAME, imageTagMutability="IMMUTABLE", tags=TAGS)
    trial.stack["StackStatus"] = "CREATE_COMPLETE"
    assert trial.phase("poll") == {"state": "wait"}
    trial.cfn.update_stack.assert_called_once_with(StackName=STACK_ID, UsePreviousTemplate=True, Tags=TAGS,
        Parameters=[{"ParameterKey": "Image", "ParameterValue": IMAGE}])


@pytest.mark.parametrize("now", [NOW.replace(hour=16), NOW.replace(hour=23),
                                 NOW.replace(day=12), datetime(2027, 1, 9, 18, tzinfo=controller.JST)])
def test_outside_approved_gpu_window_has_no_side_effects(trial, now):
    with pytest.raises(ValueError, match="Outside the approved GPU window"):
        trial.phase("poll", now=now)
    trial.cfn.describe_stacks.assert_not_called()
    trial.client.invoke.assert_not_called()


def test_execution_and_stack_ownership_are_checked(trial):
    with pytest.raises(ValueError, match="Wrong state machine"):
        trial.phase("cleanup", execution=EXECUTION.replace("toyama-daily-flow", "other-flow"))
    trial.stack["Tags"] = [{"Key": "TrialId", "Value": "unrelated"}]
    with pytest.raises(ValueError, match="Stack ownership changed"):
        trial.phase("cleanup")
    trial.cfn.delete_stack.assert_not_called()
    trial.ecr.delete_repository.assert_not_called()


def test_poll_stops_an_expired_trial(trial):
    with pytest.raises(ValueError, match="GPU trial expired"):
        trial.phase("poll", now=NOW + timedelta(minutes=40))
    trial.client.invoke.assert_not_called()


@pytest.mark.parametrize("outcome", ["published", "skip", "wait", "not-ready", "save-failed"])
def test_poll_only_publishes_output_from_the_qualified_gpu_function(trial, outcome):
    payload = {"contexts": {"14": [10, 20]}, "notices": {}}
    meta = {"day": "2026-12-14", "input_sha": "fixture"}
    prediction = {"predictions": {"14": [24]}}
    saved = {"committed": True, "available": 1}
    guard = {"version": "2", "ready": True}
    expected = [{"name": controller.GUARD, "payload": {"action": "check"}},
                {"name": controller.CPU, "payload": {"action": "gpu-input"}}]
    if outcome == "skip":
        invokes(trial, guard, {"skip": True})
        assert trial.phase("poll") == {"state": "already-issued"}
    else:
        expected.append({"name": NAME, "payload": payload, "Qualifier": "$LATEST.PUBLISHED"})
        preparation = {"skip": False, "payload": payload, "meta": meta}
        if outcome in ("wait", "not-ready"):
            invokes(trial, guard, preparation, GpuBusy() if outcome == "wait" else BlockingIOError())
            assert trial.phase("poll") == {"state": "wait"}
        else:
            expected.append({"name": controller.CPU, "payload": {"action": "gpu-save", "meta": meta, "output": prediction}})
            if outcome == "save-failed":
                invokes(trial, guard, preparation, prediction, {"committed": False, "available": 0})
                with pytest.raises(ValueError, match="Missing GPU publication"):
                    trial.phase("poll")
            else:
                invokes(trial, guard, preparation, prediction, saved)
                assert trial.phase("poll") == {"state": "published", "result": saved}
    assert request(trial, *expected)


def test_cleanup_cancels_update_then_deletes_stack_then_only_owned_clock(trial):
    trial.stack["StackStatus"] = "UPDATE_IN_PROGRESS"
    assert trial.phase("cleanup", now=NOW.replace(hour=23)) == {"state": "wait"}
    trial.cfn.cancel_update_stack.assert_called_once_with(StackName=STACK_ID)
    trial.cfn.delete_stack.assert_not_called()
    trial.stack["StackStatus"] = "UPDATE_ROLLBACK_COMPLETE"
    assert trial.phase("cleanup") == {"state": "wait"}
    trial.cfn.delete_stack.assert_called_once_with(StackName=STACK_ID)
    trial.ecr.delete_repository.assert_not_called()
    trial.stack["StackStatus"] = "DELETE_COMPLETE"
    assert trial.phase("cleanup") == {"state": "done"}
    trial.ecr.delete_repository.assert_called_once_with(repositoryName=NAME, force=False)


def test_missing_stack_allows_only_owned_clock_cleanup(trial):
    trial.cfn.describe_stacks.side_effect = StackError("ValidationError", "Stack does not exist")
    trial.ecr.list_tags_for_resource.return_value = {"tags": [{"Key": "TrialId", "Value": "other"}]}
    with pytest.raises(ValueError, match="Wrong clock owner"):
        trial.phase("cleanup")
    trial.ecr.delete_repository.assert_not_called()
    trial.ecr.list_tags_for_resource.side_effect = MissingRepository()
    assert trial.phase("cleanup") == {"state": "done"}


def test_workflow_routes_failures_and_gpu_results_through_release():
    definition = flow_template.definition()
    states = definition["States"]
    assert definition["TimeoutSeconds"] == 4200
    assert states["Allocate"]["Parameters"]["execution.$"] == "$$.Execution.Id"
    assert states["Allocate"]["Catch"][0]["Next"] == "Release"
    assert states["Advance"]["Catch"][0]["Next"] == "Release"
    assert states["Pending"]["Default"] == "Release"
    assert states["Release"]["Parameters"]["phase"] == "cleanup"
    assert states["Deleting"]["Choices"][0]["Next"] == "WaitForDeletion"
    assert states["WaitForDeletion"]["Next"] == "Release"
    assert states["CheckResult"]["Choices"][0]["Next"] == "Failed"


def test_rendered_schedule_is_bounded_and_controller_cannot_access_s3():
    template = flow_template.render()
    resources = template["Resources"]
    assert template["Parameters"]["TimerState"]["Default"] == "DISABLED"
    timer = resources["Timer"]["Properties"]
    assert timer["ScheduleExpression"] == "cron(0 18 * * ? *)"
    assert timer["ScheduleExpressionTimezone"] == "Asia/Tokyo"
    assert timer["EndDate"].startswith("2027-01-08T14:59:59")
    assert timer["Target"]["Arn"] == {"Ref": "Flow"}
    policy = resources["ControllerRole"]["Properties"]["Policies"][0]["PolicyDocument"]["Statement"]
    published = flow_template.resource("lambda", "function:toyama-gpu-" + "?" * 12 + ":$LATEST.PUBLISHED")
    read, = [row for row in policy if row["Resource"] == published and "lambda:GetFunction" in row["Action"]]
    assert read["Condition"]["ForAnyValue:StringEquals"]["aws:CalledVia"] == "cloudformation.amazonaws.com"
    assert not any(action.startswith("s3:") or action == "*" for row in policy
                   for action in ([row["Action"]] if isinstance(row["Action"], str) else row["Action"]))


def test_extract_uses_visible_text_and_requires_event_year_and_venue():
    raw = ('<script>Hidden script</script><main>BuriKaigi 2027 <b>富山国際会議場</b> 1月8日</main>'
           '<svg><text>Hidden SVG</text></svg><style>Hidden styles</style>').encode()
    assert event_labels.extract(raw, "2027") == "BuriKaigi 2027 富山国際会議場 1月8日"
    with pytest.raises(ValueError, match="venue has changed"):
        event_labels.extract(raw, "2026")
    with pytest.raises(ValueError, match="venue has changed"):
        event_labels.extract("<main>BuriKaigi 2027</main><script>富山国際会議場</script>".encode(), "2027")
    bounded = "<main>BuriKaigi 2027 富山国際会議場 " + "文" * 650 + "</main>"
    assert len(event_labels.extract(bounded.encode(), "2027")) == 600


def test_fetch_records_provenance_from_only_the_two_configured_sources(monkeypatch):
    previous = "<main>BuriKaigi 2026 富山国際会議場</main>".encode()
    opener = Mock()
    opener.open.side_effect = [BytesIO(previous), BytesIO(b"x" * (512 * 1024 + 1))]
    factory = Mock(return_value=opener)
    monkeypatch.setattr(event_labels, "build_opener", factory)
    result = event_labels.fetch()
    assert opener.open.call_args_list == [
        call(event_labels.SOURCES["previous"][1], timeout=10),
        call(event_labels.SOURCES["current"][1], timeout=10),
    ]
    assert all(isinstance(entry.args[0], event_labels.NoRedirect) for entry in factory.call_args_list)
    assert result["previous"]["sha256"] == sha256(previous).hexdigest()
    assert datetime.fromisoformat(result["previous"]["fetched"]).utcoffset() == timedelta(0)
    assert result["current"] == {"source": event_labels.SOURCES["current"][1], "error": "ValueError"}


def test_gpu_worker_input_validation_runs_without_loading_models(monkeypatch):
    model_loader = Mock(side_effect=AssertionError("Validation must not load models"))
    monkeypatch.setitem(sys.modules, "app", SimpleNamespace(_load_models=model_loader, QUESTIONS={}))
    validate = runpy.run_path(str(ROOT / "tools/gpu_lambda/forecast.py"))["validated"]
    contexts = {f"{site:02d}": [None] * 672 for site in range(1, 28)}
    notices = {"current": "BuriKaigi 2027"}
    with pytest.raises(ValueError, match="No history"):
        validate({"contexts": contexts, "notices": notices})
    contexts["14"][0] = 1
    histories, result = validate({"contexts": contexts, "notices": notices})
    assert list(histories) == ["14"] and histories["14"][0] == 1 and result == notices
    for invalid in [-1, True, float("inf"), float("nan")]:
        contexts["14"][0] = invalid
        with pytest.raises(ValueError, match="Invalid hourly history"):
            validate({"contexts": contexts, "notices": notices})
    with pytest.raises(ValueError, match="Invalid announcement"):
        validate({"contexts": contexts, "notices": {"current": "x" * 801}})
    model_loader.assert_not_called()
