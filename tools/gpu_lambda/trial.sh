#!/usr/bin/env bash
# A single explicitly requested Tokyo smoke test. No persistent endpoint or schedule.
set -euo pipefail
cd "$(dirname "$0")/../.."
export AWS_PAGER="" AWS_DEFAULT_REGION=ap-northeast-1 AWS_MAX_ATTEMPTS=2
region=$AWS_DEFAULT_REGION
cloud() { aws --region "$region" --no-cli-pager "$@"; }
account=$(cloud sts get-caller-identity --query Account --output text)
if [[ ! "$account" =~ ^[0-9]{12}$ || "$account" != "${EXPECTED_ACCOUNT:-}" ]]; then
    echo "Set EXPECTED_ACCOUNT to the intended 12-digit account ID." >&2
    exit 2
fi
quota=$(cloud service-quotas get-service-quota --service-code ec2 --quota-code L-DB2E81BA --query Quota.Value --output text)
if ! awk -v q="$quota" 'BEGIN {exit !(q+0 >= 4)}'; then
    echo "G/VT On-Demand quota is $quota vCPU. Need at least 4. Stopping before creation." >&2
    exit 3
fi
vpc=$(cloud ec2 describe-vpcs --filters Name=is-default,Values=true --query 'Vpcs[0].VpcId' --output text)
[[ "$vpc" == vpc-* ]] || { echo "No default VPC" >&2; exit 4; }
zones=$(cloud ec2 describe-instance-type-offerings --location-type availability-zone \
    --filters Name=instance-type,Values=g6.xlarge --query 'InstanceTypeOfferings[].Location' --output text)
[[ -n "$zones" ]] || exit 4
subnets=$(cloud ec2 describe-subnets --filters Name=vpc-id,Values="$vpc" Name=default-for-az,Values=true \
    Name=availability-zone,Values="$(tr '\t' ',' <<<"$zones")" \
    --query 'Subnets[?AvailableIpAddressCount > `4`].SubnetId' --output text | tr '\t' ',')
[[ "$subnets" == subnet-* ]] || { echo "No matching default subnet" >&2; exit 4; }
image=$(docker image inspect toyama-gpu:smoke --format '{{.Id}}')
echo "Tokyo / g6.xlarge / max 4 vCPU / $image"
case "${1:-check}" in
    check) exit 0 ;;
    run-once) ;;
    *) exit 2 ;;
esac

name="toyama-gpu-$(python3 -c 'import secrets; print(secrets.token_hex(6))')"
work="$PWD/.artifacts/gpu/$name"
mkdir -p "$work"
echo "Stack and repository: $name"
registry="$account.dkr.ecr.$region.amazonaws.com"
uri="$registry/$name"
# Record ownership before either create call. Even a lost API response must lead to cleanup.
owner=$(python3 -c 'import secrets; print(secrets.token_hex(16))')
printf '%s\n' "$owner" > "$work/owner"
stack_attempted=0
repo_attempted=0
delete_stack() {
    local actual
    actual=$(cloud cloudformation describe-stacks --stack-name "$name" \
        --query 'Stacks[0].Tags[?Key==`TrialId`].Value | [0]' --output text 2>"$work/stack.err") ||
        { grep -q 'does not exist' "$work/stack.err"; return; }
    [[ "$actual" == "$owner" ]] || return 1
    cloud cloudformation delete-stack --stack-name "$name" &&
        cloud cloudformation wait stack-delete-complete --stack-name "$name"
}
delete_repository() {
    local actual
    actual=$(cloud ecr list-tags-for-resource \
        --resource-arn "arn:aws:ecr:$region:$account:repository/$name" \
        --query 'tags[?Key==`TrialId`].Value | [0]' --output text 2>"$work/repo.err") ||
        { grep -q 'RepositoryNotFoundException' "$work/repo.err"; return; }
    [[ "$actual" == "$owner" ]] || return 1
    cloud ecr delete-repository --repository-name "$name" --force >/dev/null
}
cleanup() {
    local rc=$?
    trap - EXIT
    trap '' INT TERM
    export AWS_MAX_ATTEMPTS=3
    set +e
    if (( stack_attempted )); then
        delete_stack || { echo "Verify stack removal: $name" >&2; rc=1; }
    fi
    if (( repo_attempted )); then
        delete_repository || { echo "Verify repository removal: $name" >&2; rc=1; }
    fi
    exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
repo_attempted=1
repo=$(cloud ecr create-repository --tags "Key=TrialId,Value=$owner" --repository-name "$name" --image-tag-mutability IMMUTABLE \
    --query repository.repositoryUri --output text)
[[ "$repo" == "$uri" ]]
# Use a temporary Docker config so the ECR password does not persist.
(
    export DOCKER_CONFIG
    DOCKER_CONFIG=$(mktemp -d)
    trap 'rm -f "$DOCKER_CONFIG/config.json"; rmdir "$DOCKER_CONFIG"' EXIT
    cloud ecr get-login-password | docker login --username AWS --password-stdin "$registry"
    docker tag "$image" "$uri:trial"
    docker push "$uri:trial"
)
digest=$(cloud ecr describe-images --repository-name "$name" --image-ids imageTag=trial \
    --query 'imageDetails[0].imageDigest' --output text)
[[ "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]
params=$(python3 - "$uri@$digest" "$vpc" "$subnets" <<'PY'
import json, sys
print(json.dumps([{"ParameterKey": k, "ParameterValue": v}
                  for k, v in zip(["ImageUri", "Vpc", "Subnets"], sys.argv[1:], strict=True)]))
PY
)
stack_attempted=1
stack=$(cloud cloudformation create-stack --tags "Key=TrialId,Value=$owner" --stack-name "$name" --capabilities CAPABILITY_IAM \
    --timeout-in-minutes 12 --on-failure DELETE --template-body file://tools/gpu_lambda/smoke.yaml \
    --parameters "$params" --query StackId --output text)
echo "$stack" > "$work/stack-id"
timeout 850 aws --region "$region" --no-cli-pager cloudformation wait stack-create-complete --stack-name "$stack"
version=$(cloud cloudformation describe-stacks --stack-name "$stack" \
    --query 'Stacks[0].Outputs[?OutputKey==`Version`].OutputValue | [0]' --output text)
[[ "$version" =~ ^[0-9]+$ ]]
# Waking from zero may reject requests before they are admitted. Never repeat a model failure.
export AWS_MAX_ATTEMPTS=1
for attempt in {1..24}; do
    if cloud lambda invoke --function-name "$name" --qualifier "$version" --cli-read-timeout 330 \
        --cli-binary-format raw-in-base64-out --payload '{"action":"smoke"}' \
        "$work/result.json" > "$work/invoke.json" 2>"$work/invoke.err"; then
        python3 - "$work" <<'PY'
import json, sys
from pathlib import Path
directory = Path(sys.argv[1])
status = json.loads((directory / "invoke.json").read_text())
result = json.loads((directory / "result.json").read_text())
if status.get("FunctionError") or not result["chronos"]["finite"] or not result["decider"]["classifications"]:
    raise SystemExit(f"GPU smoke failed. Inspect {directory}/result.json")
print(json.dumps(result, ensure_ascii=False, indent=2))
PY
        exit 0
    fi
    grep -Eq 'TooManyRequestsException|ResourceNotReadyException' "$work/invoke.err" ||
        { cat "$work/invoke.err" >&2; exit 1; }
    sleep 15
done
echo "No ready environment after 24 attempts." >&2
exit 1
