"""Exercise preflight and teardown locally, including a lost stack-create response."""

import os
import shutil
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[3] / "tools/gpu_lambda/trial.sh"
AWS_STUB = r"""#!/usr/bin/env bash
set -eu
shift 3  # --region, region, --no-cli-pager
echo "$1 $2" >> "$TRACE"
case "$1 $2" in
    "sts get-caller-identity") echo 000000000000 ;;
    "service-quotas get-service-quota") echo "$QUOTA" ;;
    "ec2 describe-vpcs") echo vpc-test ;;
    "ec2 describe-instance-type-offerings") echo ap-northeast-1a ;;
    "ec2 describe-subnets") echo subnet-test ;;
    "ecr create-repository")
        echo "${4#Key=TrialId,Value=}" > owner
        echo "000000000000.dkr.ecr.ap-northeast-1.amazonaws.com/$6" ;;
    "ecr get-login-password") echo synthetic ;;
    "ecr describe-images") printf 'sha256:%064d\n' 0 ;;
    "cloudformation create-stack")
        if [[ "$OUTCOME" == lost ]]; then exit 42; fi
        echo stack-id ;;
    "lambda invoke")
        echo '{"StatusCode":200}'
        echo '{"chronos":{"finite":true},"decider":{"classifications":{"setting":{}}}}' > "${!#}" ;;
    "cloudformation describe-stacks"|"ecr list-tags-for-resource")
        if [[ "$*" == *Outputs* ]]; then echo 1
        elif [[ "$MATCH" == yes ]]; then cat owner
        else echo different; fi ;;
    "cloudformation delete-stack"|"cloudformation wait"|"ecr delete-repository") ;;
    *) exit 99 ;;
esac
"""
DOCKER_STUB = """#!/usr/bin/env bash
case "$1" in
    image) echo sha256:test ;;
    login) cat >/dev/null ;;
    tag|push) ;;
    *) exit 99 ;;
esac
"""


@pytest.mark.parametrize("quota,match,outcome,code", [
    ("0.0", "yes", "lost", 3),
    ("4", "yes", "lost", 42),
    ("4", "no", "lost", 1),
    ("4", "yes", "success", 0),
])
def test_trial_uses_quota_and_ownership_guards(tmp_path, quota, match, outcome, code):
    folder = tmp_path / "tools" / "gpu_lambda"
    folder.mkdir(parents=True)
    script = shutil.copy(SCRIPT, folder)
    for name, contents in [("aws", AWS_STUB), ("docker", DOCKER_STUB)]:
        program = tmp_path / name
        program.write_text(contents)
        program.chmod(0o755)
    trace = tmp_path / "trace"
    env = {
        "PATH": f"{tmp_path}:{os.environ['PATH']}",
        "EXPECTED_ACCOUNT": "000000000000", "TRACE": str(trace), "QUOTA": quota, "MATCH": match,
        "OUTCOME": outcome,
    }
    result = subprocess.run(["bash", script, "run-once"], env=env, cwd=tmp_path, timeout=10)
    assert result.returncode == code
    calls = trace.read_text().splitlines()
    if code == 3:
        assert calls == ["sts get-caller-identity", "service-quotas get-service-quota"]
        return
    assert "cloudformation create-stack" in calls
    assert ("cloudformation delete-stack" in calls) == (match == "yes")
    assert ("ecr delete-repository" in calls) == (match == "yes")
    assert calls.count("lambda invoke") == int(outcome == "success")
