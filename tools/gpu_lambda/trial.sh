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
check_quota() {
    local quota
    quota=$(cloud service-quotas get-service-quota --service-code ec2 --quota-code L-DB2E81BA \
        --query Quota.Value --output text)
    if [[ ! "$quota" =~ ^4([.]0+)?$ ]]; then
        echo "G/VT On-Demand quota is $quota vCPU. This single-instance trial requires an effective quota of exactly 4." >&2
        exit 3
    fi
}
check_quota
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
echo "Tokyo / g6.xlarge / EC2 quota 4 vCPU / $image"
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
cleanup_cloud() { timeout 30 aws --region "$region" --no-cli-pager "$@"; }
delete_stack() {
    local response actual status
    local stack_ref=${stack:-$name}
    local deadline=$((SECONDS + 900))
    local cancellation_requested=0 deletion_requested=0 missing_checks=0
    while (( SECONDS < deadline )); do
        if ! response=$(cleanup_cloud cloudformation describe-stacks --stack-name "$stack_ref" \
            --query 'Stacks[0].[StackStatus, Tags[?Key==`TrialId`].Value | [0]]' --output text 2>&1); then
            printf '%s\n' "$response" > "$work/stack.err"
            if [[ "$response" != *ValidationError* || "$response" != *"Stack with id $stack_ref does not exist"* ]]; then
                return 1
            fi
            # A create request without a returned ID may take a moment to appear by name.
            if [[ -n "${stack:-}" ]] || (( ++missing_checks >= 3 )); then
                return 0
            fi
        else
            missing_checks=0
            IFS=$'\t' read -r status actual <<< "$response"
            [[ "$actual" == "$owner" ]] || return 1
            case "$status" in
                DELETE_COMPLETE) return 0 ;;
                UPDATE_IN_PROGRESS)
                    if (( ! cancellation_requested )); then
                        cancellation_requested=1
                        # The update may finish before cancellation or the response may get lost.
                        # Describe the stack again before deciding whether it can be deleted.
                        cleanup_cloud cloudformation cancel-update-stack --stack-name "$stack_ref" \
                            > "$work/cancel-update.log" 2>&1 || true
                    fi ;;
                *_IN_PROGRESS) ;;
                *_COMPLETE|*_FAILED)
                    if [[ "$status" == DELETE_FAILED ]] && (( deletion_requested )); then
                        return 1
                    fi
                    if (( ! deletion_requested )); then
                        deletion_requested=1
                        cleanup_cloud cloudformation delete-stack --stack-name "$stack_ref" \
                            > "$work/delete-stack.log" 2>&1 || true
                    fi ;;
                *) return 1 ;;
            esac
        fi
        sleep 10
    done
    return 1
}
delete_repository() {
    local response
    if ! response=$(cleanup_cloud ecr list-tags-for-resource \
        --resource-arn "arn:aws:ecr:$region:$account:repository/$name" \
        --query 'tags[?Key==`TrialId`].Value | [0]' --output text 2>&1); then
        printf '%s\n' "$response" > "$work/repo.err"
        if [[ "$response" == *RepositoryNotFoundException* ]]; then
            return 0
        fi
        return 1
    fi
    [[ "$response" == "$owner" ]] || return 1
    cleanup_cloud ecr delete-repository --repository-name "$name" --force >/dev/null
}
cleanup() {
    local rc=$?
    trap - EXIT
    trap '' INT TERM
    export AWS_MAX_ATTEMPTS=3
    set +e
    if (( stack_attempted )) && ! delete_stack; then
        echo "Verify stack removal: $name" >&2
        if (( repo_attempted )); then
            echo "Retained image for stack recovery. Verify repository removal after the stack is gone: $name" >&2
        fi
        rc=1
    elif (( repo_attempted )); then
        delete_repository || { echo "Verify repository removal: $name" >&2; rc=1; }
    fi
    exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
# Prove that Lambda accepts the capacity provider before uploading the image.
capacity_params=$(python3 - "$vpc" "$subnets" <<'PYCODE'
import json, sys
print(json.dumps([{"ParameterKey": key, "ParameterValue": value}
                  for key, value in zip(("Vpc", "Subnets"), sys.argv[1:], strict=True)]))
PYCODE
)
stack_attempted=1
stack=$(cloud cloudformation create-stack --tags "Key=TrialId,Value=$owner" --stack-name "$name" --capabilities CAPABILITY_IAM \
    --timeout-in-minutes 12 --on-failure DELETE --template-body file://tools/gpu_lambda/smoke.yaml \
    --parameters "$capacity_params" --query StackId --output text)
echo "$stack" > "$work/stack-id"
timeout 850 aws --region "$region" --no-cli-pager cloudformation wait stack-create-complete --stack-name "$stack"
echo "Capacity provider ready. Uploading the trial image."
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
params=$(python3 - "$uri@$digest" <<'PYCODE'
import json, sys
print(json.dumps([{"ParameterKey": "ImageUri", "ParameterValue": sys.argv[1]},
                  *({"ParameterKey": key, "UsePreviousValue": True} for key in ("Vpc", "Subnets"))]))
PYCODE
)
check_quota
cloud cloudformation update-stack --stack-name "$stack" --capabilities CAPABILITY_IAM \
    --use-previous-template --parameters "$params" --query StackId --output text >/dev/null
timeout 850 aws --region "$region" --no-cli-pager cloudformation wait stack-update-complete --stack-name "$stack"
version=$(cloud cloudformation describe-stacks --stack-name "$stack" \
    --query 'Stacks[0].Outputs[?OutputKey==`Version`].OutputValue | [0]' --output text)
[[ "$version" =~ ^[0-9]+$ ]]
# Waking from zero may reject requests before they are admitted. Never repeat a model failure.
export AWS_MAX_ATTEMPTS=1
for attempt in {1..24}; do
    check_quota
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
