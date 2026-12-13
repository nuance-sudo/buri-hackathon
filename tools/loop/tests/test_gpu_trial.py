"""Exercise preflight and teardown locally, including a lost stack-create response."""

import os
import shutil
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[3] / "tools/gpu_lambda/trial.sh"
AWS_STUB = r"""#!/usr/bin/env bash
set -eu
[[ "$1 $2 $3" == "--region ap-northeast-1 --no-cli-pager" ]]
shift 3
if [[ "${4-}" == toyama-gpu-guard ]]; then
    echo "guard $1 $2" >> "$TRACE"
    phase=$(grep -c '^guard cloudformation describe-stacks$' "$TRACE")
    failure=
    if [[ "$phase" == "$GUARD_PHASE" ]]; then failure=$GUARD_FAILURE; fi
    case "$1 $2" in
        "cloudformation describe-stacks")
            case "$failure" in
                absent) exit 254 ;;
                version) printf 'arn:aws:cloudformation:ap-northeast-1:000000000000:stack/toyama-gpu-guard/test\tCREATE_COMPLETE\t1\n' ;;
                stack_status) printf 'arn:aws:cloudformation:ap-northeast-1:000000000000:stack/toyama-gpu-guard/test\tUPDATE_IN_PROGRESS\t2\n' ;;
                account) printf 'arn:aws:cloudformation:ap-northeast-1:111111111111:stack/toyama-gpu-guard/test\tCREATE_COMPLETE\t2\n' ;;
                *) printf 'arn:aws:cloudformation:ap-northeast-1:000000000000:stack/toyama-gpu-guard/test\tCREATE_COMPLETE\t2\n' ;;
            esac ;;
        "events describe-rule")
            schedule='rate(2 minutes)'
            if [[ "$failure" == wrong_rate ]]; then schedule='rate(1 day)'; fi
            rule_state=ENABLED
            if [[ "$failure" == rule_disabled ]]; then rule_state=DISABLED; fi
            printf 'arn:aws:events:ap-northeast-1:000000000000:rule/toyama-gpu-guard\t%s\t%s\n' "$rule_state" "$schedule" ;;
        "events list-targets-by-rule")
            [[ "$6" == "length(Targets[?Arn=='arn:aws:lambda:ap-northeast-1:000000000000:function:toyama-gpu-guard'])" ]]
            if [[ "$failure" == wrong_target ]]; then echo 0; else echo 1; fi ;;
        "lambda get-function-configuration")
            function_state=Active
            if [[ "$failure" == function_pending ]]; then function_state=Pending; fi
            printf 'arn:aws:lambda:ap-northeast-1:000000000000:function:toyama-gpu-guard\t%s\n' "$function_state" ;;
        "lambda invoke")
            [[ "$5 $6 $7 $8" == '--payload {"action":"check"} --cli-binary-format raw-in-base64-out' ]]
            case "$failure" in
                invoke_error) exit 254 ;;
                function_error) echo '{"StatusCode":200,"FunctionError":"Unhandled"}' ;;
                *) echo '{"StatusCode":200}' ;;
            esac
            case "$failure" in
                not_ready) echo '{"ready":false,"version":"2"}' ;;
                invoke_version) echo '{"ready":true,"version":"1"}' ;;
                invalid_json) echo '<invalid>' ;;
                *) echo '{"ready":true,"version":"2"}' ;;
            esac > "${!#}" ;;
        *) exit 99 ;;
    esac
    exit 0
fi
if [[ "$1 $2" == "cloudformation wait" ]]; then
    echo "$1 $2 $3" >> "$TRACE"
else
    echo "$1 $2" >> "$TRACE"
fi
case "$1 $2" in
    "sts get-caller-identity") echo 000000000000 ;;
    "service-quotas get-service-quota")
        count=$(grep -c "service-quotas get-service-quota" "$TRACE")
        if [[ "$count" == "$QUOTA_CHANGE" ]]; then echo 8; else echo "$QUOTA"; fi ;;
    "ec2 describe-vpcs") echo vpc-test ;;
    "ec2 describe-instance-type-offerings") echo ap-northeast-1a ;;
    "ec2 describe-subnets") echo subnet-test ;;
    "ecr create-repository")
        [[ "${4#Key=TrialId,Value=}" == "$(cat owner)" && "$5" == Key=ToyamaGpuGuard,Value=v1 ]]
        echo "000000000000.dkr.ecr.ap-northeast-1.amazonaws.com/$7" ;;
    "ecr get-login-password") echo synthetic ;;
    "ecr describe-images") printf 'sha256:%064d\n' 0 ;;
    "cloudformation create-stack")
        echo "${4#Key=TrialId,Value=}" > owner
        [[ "$5" == Key=ToyamaGpuGuard,Value=v1 && "$*" != *ImageUri* ]]
        if [[ "$OUTCOME" == lost || "$OUTCOME" == absent_* || "$OUTCOME" == denied ]]; then exit 42; fi
        echo stack-id ;;
    "cloudformation update-stack")
        [[ "$3 $4 $7 $8" == "--stack-name stack-id --use-previous-template --tags" &&
           "${9#Key=TrialId,Value=}" == "$(cat owner)" && "${10}" == Key=ToyamaGpuGuard,Value=v1 &&
           "$*" == *@sha256:* && "$*" == *UsePreviousValue* ]]
        [[ "$OUTCOME" != update_failed ]] || exit 43
        echo stack-id ;;
    "lambda invoke")
        [[ "$5" == --qualifier && "$6" == '$LATEST.PUBLISHED' ]]
        if [[ "$OUTCOME" == retry_near_deadline ]]; then
            echo 'ResourceNotReadyException' >&2
            exit 47
        fi
        echo '{"StatusCode":200}'
        echo '{"chronos":{"finite":true},"decider":{"classifications":{"setting":{}}}}' > "${!#}" ;;
    "cloudformation describe-stacks")
        if [[ "$OUTCOME" == absent_* ]]; then
            msg="An error occurred (ValidationError) when calling the DescribeStacks operation: Stack with id $4 does not exist"
            if [[ "$OUTCOME" == absent_stderr ]]; then echo "$msg" >&2; else echo "$msg"; fi
            exit 254
        elif [[ "$OUTCOME" == denied ]]; then
            echo "AccessDenied: resource does not exist" >&2
            exit 254
        elif [[ "$MATCH" != yes ]]; then
            printf '%s\tdifferent\n' "${STACK_STATUS:-UPDATE_IN_PROGRESS}"
        elif [[ -n "$STACK_SEQUENCE" ]]; then
            index=$(grep -c '^cloudformation describe-stacks$' "$TRACE")
            IFS=, read -ra statuses <<< "$STACK_SEQUENCE"
            printf '%s\t%s\n' "${statuses[index - 1]}" "$(cat owner)"
        elif grep -q '^cloudformation delete-stack$' "$TRACE" ||
             { [[ "$STACK_STATUS" == DELETE_IN_PROGRESS ]] &&
               [[ $(grep -c '^cloudformation describe-stacks$' "$TRACE") -gt 1 ]]; }; then
            printf 'DELETE_COMPLETE\t%s\n' "$(cat owner)"
        else
            printf '%s\t%s\n' "${STACK_STATUS:-CREATE_COMPLETE}" "$(cat owner)"
        fi ;;
    "ecr list-tags-for-resource")
        if [[ "$MATCH" == yes ]]; then cat owner; else echo different; fi ;;
    "cloudformation wait")
        if [[ "$3" == stack-create-complete && "$OUTCOME" == capacity_failed ]]; then exit 44; fi ;;
    "cloudformation cancel-update-stack")
        # The cancel response can be lost after the operation was applied.
        [[ "$OUTCOME" != update_failed ]] || exit 45 ;;
    "cloudformation delete-stack"|"ecr delete-repository") ;;
    "sns publish")
        [[ "$3 $4" == "--topic-arn arn:aws:sns:ap-northeast-1:000000000000:toyama-gpu-guard" &&
           "$5 $6" == "--subject Toyama GPU trial failed" && "$7" == --message &&
           "$8" =~ ^Trial\ toyama-gpu-[a-f0-9]{12}\ failed\.\ Cleanup:\ (complete|incomplete|not\ needed)\.$ &&
           "$AWS_MAX_ATTEMPTS" == 1 ]]
        printf '%s\n' "$8" > "$TRACE.notification"
        [[ "$SNS_FAIL" != yes ]] || exit 46 ;;
    *) exit 99 ;;
esac
"""
TIMEOUT_STUB = r"""#!/usr/bin/env bash
set -eu
if [[ "$1" == --signal=KILL ]]; then
    printf '%s %s %s\n' "${2%s}" "$7" "$8" >> "$TRACE.deadline"
    if [[ "$DEADLINE_COMMAND" == "$7 $8" ]]; then exit 124; fi
    if [[ "$DEADLINE_TEST_DELAYS" == yes && "$7" == cloudformation ]]; then /usr/bin/sleep 1; fi
    shift 2
else
    shift
fi
exec "$@"
"""
DOCKER_STUB = """#!/usr/bin/env bash
case "$1" in
    image) echo sha256:test ;;
    login) cat >/dev/null ;;
    tag|push) ;;
    *) exit 99 ;;
esac
"""


def test_template_does_not_allocate_a_second_version():
    # CloudFormation already publishes $LATEST.PUBLISHED, which occupies the one L4.
    template = SCRIPT.with_name("smoke.yaml").read_text()
    assert "AWS::Lambda::Version" not in template


def run_trial(
    tmp_path, *, quota="4", quota_change="0", match="yes", outcome="success", stack_status="", stack_sequence="",
    guard_failure="", guard_phase="1", sns_fail="no", command="run-once",
    deadline_command="", deadline_test_delays="no", near_deadline=False,
):
    folder = tmp_path / "tools" / "gpu_lambda"
    folder.mkdir(parents=True)
    script = shutil.copy(SCRIPT, folder)
    if near_deadline:
        # Use the production deadline logic with an artificially short window in this copy.
        script_path = Path(script)
        script_path.write_text(script_path.read_text().replace("SECONDS + 45 * 60", "SECONDS + 10"))
    for name, contents in [
        ("aws", AWS_STUB), ("docker", DOCKER_STUB), ("sleep", "#!/bin/sh\nexit 0\n"), ("timeout", TIMEOUT_STUB),
    ]:
        program = tmp_path / name
        program.write_text(contents)
        program.chmod(0o755)
    trace = tmp_path / "trace"
    env = {
        "PATH": f"{tmp_path}:{os.environ['PATH']}",
        "EXPECTED_ACCOUNT": "000000000000", "TRACE": str(trace), "QUOTA": quota, "MATCH": match,
        "OUTCOME": outcome, "QUOTA_CHANGE": quota_change, "STACK_STATUS": stack_status, "STACK_SEQUENCE": stack_sequence,
        "GUARD_FAILURE": guard_failure, "GUARD_PHASE": guard_phase, "SNS_FAIL": sns_fail,
        "DEADLINE_COMMAND": deadline_command, "DEADLINE_TEST_DELAYS": deadline_test_delays,
    }
    result = subprocess.run(["bash", script, command], env=env, cwd=tmp_path, timeout=10)
    return result.returncode, trace.read_text().splitlines()


@pytest.mark.parametrize("quota,quota_change,match,outcome,stack_status,code", [
    ("0.0", "0", "yes", "lost", "", 3),
    ("8", "0", "yes", "success", "", 3),
    ("4", "0", "yes", "lost", "", 42),
    ("4", "0", "no", "lost", "", 1),
    ("4", "0", "yes", "absent_stderr", "", 42),
    ("4", "0", "yes", "absent_stdout", "", 42),
    ("4", "0", "yes", "denied", "", 1),
    ("4", "0", "yes", "capacity_failed", "DELETE_COMPLETE", 44),
    ("4", "0", "yes", "capacity_failed", "DELETE_IN_PROGRESS", 44),
    ("4", "0", "yes", "update_failed", "", 43),
    ("4", "2", "yes", "success", "", 3),
    ("4", "3", "yes", "success", "", 3),
    ("4.0", "0", "yes", "success", "", 0),
])
def test_trial_uses_quota_and_ownership_guards(tmp_path, quota, quota_change, match, outcome, stack_status, code):
    result, calls = run_trial(tmp_path, quota=quota, quota_change=quota_change, match=match,
                              outcome=outcome, stack_status=stack_status)
    assert result == code
    quota_calls = [i for i, call in enumerate(calls) if call == "service-quotas get-service-quota"]
    if quota not in ("4", "4.0"):
        assert calls == ["sts get-caller-identity", "service-quotas get-service-quota"]
        return
    assert calls.index("cloudformation create-stack") > quota_calls[0]
    assert ("cloudformation delete-stack" in calls) == (
        match == "yes" and not outcome.startswith("absent_") and outcome != "denied" and not stack_status
    )
    if outcome in ("capacity_failed", "lost", "denied") or outcome.startswith("absent_"):
        assert "ecr create-repository" not in calls
        assert "cloudformation update-stack" not in calls
        assert "lambda invoke" not in calls
        return
    assert calls.index("cloudformation wait stack-create-complete") < calls.index("ecr create-repository")
    assert calls.index("ecr describe-images") < quota_calls[1]
    assert "ecr delete-repository" in calls
    if quota_change == "2":
        assert "cloudformation update-stack" not in calls
    else:
        assert calls.index("cloudformation update-stack") > quota_calls[1]
    if outcome == "success" and quota_change != "2":
        assert calls.index("cloudformation wait stack-update-complete") < quota_calls[2]
    assert calls.count("lambda invoke") == (1 if code == 0 else 0)
    if code == 0:
        assert calls.index("lambda invoke") > quota_calls[2]
        guard_calls = [i for i, call in enumerate(calls) if call == "guard lambda invoke"]
        assert len(guard_calls) == 2
        assert guard_calls[0] < calls.index("cloudformation create-stack")
        assert quota_calls[1] < guard_calls[1] < calls.index("cloudformation update-stack")
        assert "sns publish" not in calls
    else:
        assert calls.count("sns publish") == 1


@pytest.mark.parametrize("states,cancel", [
    ("UPDATE_IN_PROGRESS,UPDATE_ROLLBACK_IN_PROGRESS,UPDATE_ROLLBACK_COMPLETE_CLEANUP_IN_PROGRESS,"
     "UPDATE_ROLLBACK_COMPLETE,DELETE_IN_PROGRESS,DELETE_COMPLETE", True),
    ("UPDATE_COMPLETE_CLEANUP_IN_PROGRESS,UPDATE_COMPLETE,DELETE_COMPLETE", False),
    ("UPDATE_ROLLBACK_IN_PROGRESS,UPDATE_ROLLBACK_COMPLETE,DELETE_COMPLETE", False),
])
def test_cleanup_waits_until_stack_can_be_deleted(tmp_path, states, cancel):
    result, calls = run_trial(tmp_path, outcome="update_failed", stack_sequence=states)
    assert result == 43
    assert calls.count("cloudformation cancel-update-stack") == int(cancel)
    if cancel:
        assert calls.index("cloudformation describe-stacks") < calls.index("cloudformation cancel-update-stack")
    deleted = calls.index("cloudformation delete-stack")
    expected = states.split(",")
    first_terminal = next(i for i, state in enumerate(expected) if state.endswith("_COMPLETE"))
    assert calls[:deleted].count("cloudformation describe-stacks") == first_terminal + 1
    image_deleted = calls.index("ecr delete-repository")
    assert deleted < image_deleted
    assert calls[:image_deleted].count("cloudformation describe-stacks") == len(expected)
    assert "lambda invoke" not in calls


def test_cleanup_retains_the_image_when_stack_could_not_be_deleted(tmp_path):
    result, calls = run_trial(tmp_path, outcome="update_failed", stack_sequence="UPDATE_ROLLBACK_COMPLETE,DELETE_FAILED")
    assert result == 1
    assert "cloudformation delete-stack" in calls
    assert "ecr delete-repository" not in calls


def test_cleanup_does_not_cancel_or_delete_an_unowned_update(tmp_path):
    result, calls = run_trial(tmp_path, outcome="update_failed", match="no", stack_status="UPDATE_IN_PROGRESS")
    assert result == 1
    assert "cloudformation cancel-update-stack" not in calls
    assert "cloudformation delete-stack" not in calls
    assert "ecr delete-repository" not in calls


@pytest.mark.parametrize("failure", [
    "absent", "version", "stack_status", "account", "rule_disabled", "wrong_rate", "wrong_target", "function_pending",
    "invoke_error", "function_error", "not_ready", "invoke_version", "invalid_json",
])
def test_unhealthy_guard_blocks_resource_creation(tmp_path, failure):
    result, calls = run_trial(tmp_path, guard_failure=failure)
    assert result == 5
    assert "cloudformation create-stack" not in calls
    assert "ecr create-repository" not in calls
    assert "lambda invoke" not in calls
    assert calls.count("sns publish") == 1
    assert (tmp_path / "trace.notification").read_text().endswith("Cleanup: not needed.\n")


def test_guard_loss_before_update_blocks_gpu_even_if_notification_fails(tmp_path):
    result, calls = run_trial(tmp_path, guard_failure="rule_disabled", guard_phase="2", sns_fail="yes")
    assert result == 5
    assert "cloudformation update-stack" not in calls
    assert "lambda invoke" not in calls
    assert calls.count("sns publish") == 1
    assert calls.index("cloudformation delete-stack") < calls.index("ecr delete-repository") < calls.index("sns publish")
    assert (tmp_path / "trace.notification").read_text().endswith("Cleanup: complete.\n")


def test_cleanup_failure_alert_reports_incomplete_release(tmp_path):
    result, calls = run_trial(tmp_path, outcome="update_failed", stack_sequence="UPDATE_ROLLBACK_COMPLETE,DELETE_FAILED")
    assert result == 1
    assert calls.count("sns publish") == 1
    assert calls.index("cloudformation delete-stack") < calls.index("sns publish")
    assert (tmp_path / "trace.notification").read_text().endswith("Cleanup: incomplete.\n")


def test_check_does_not_call_guard_or_modify_aws(tmp_path):
    result, calls = run_trial(tmp_path, command="check", guard_failure="absent")
    assert result == 0
    assert calls == [
        "sts get-caller-identity", "service-quotas get-service-quota", "ec2 describe-vpcs",
        "ec2 describe-instance-type-offerings", "ec2 describe-subnets",
    ]


def test_update_wait_and_inference_share_one_45_minute_budget(tmp_path):
    result, calls = run_trial(tmp_path, deadline_test_delays="yes")
    assert result == 0
    deadlines = [line.split(" ", 1) for line in (tmp_path / "trace.deadline").read_text().splitlines()]
    assert [command for _, command in deadlines] == [
        "cloudformation update-stack", "cloudformation wait", "service-quotas get-service-quota", "lambda invoke",
    ]
    update, wait, quota, invoke = (int(duration) for duration, _ in deadlines)
    assert 2700 >= update > wait > quota >= invoke > 0


@pytest.mark.parametrize("command", [
    "cloudformation update-stack", "cloudformation wait", "service-quotas get-service-quota", "lambda invoke",
])
def test_deadline_releases_resources_and_skips_inference_retries(tmp_path, command):
    result, calls = run_trial(tmp_path, deadline_command=command)
    assert result == 124
    assert "lambda invoke" not in calls  # The timeout stub ends the command before it can run.
    assert calls.index("cloudformation delete-stack") < calls.index("ecr delete-repository") < calls.index("sns publish")
    assert (tmp_path / "trace.notification").read_text().endswith("Cleanup: complete.\n")


def test_readiness_rejection_near_deadline_is_not_retried(tmp_path):
    result, calls = run_trial(tmp_path, outcome="retry_near_deadline", near_deadline=True)
    assert result == 124
    assert calls.count("lambda invoke") == 1
    assert calls.index("lambda invoke") < calls.index("cloudformation delete-stack") < calls.index("ecr delete-repository")
