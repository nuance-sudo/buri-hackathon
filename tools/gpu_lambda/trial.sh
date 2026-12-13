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
    local quota client=${1:-cloud}
    quota=$("$client" service-quotas get-service-quota --service-code ec2 --quota-code L-DB2E81BA \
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

guard_name=toyama-gpu-guard
guard_function_arn="arn:aws:lambda:$region:$account:function:$guard_name"
guard_topic_arn="arn:aws:sns:$region:$account:$guard_name"
guard_tag="Key=ToyamaGpuGuard,Value=v1"
name="toyama-gpu-$(python3 -c 'import secrets; print(secrets.token_hex(6))')"
work="$PWD/.artifacts/gpu/$name"
mkdir -p "$work"
echo "Stack and repository: $name"
registry="$account.dkr.ecr.$region.amazonaws.com"
uri="$registry/$name"
# Record ownership before either create call. Even a lost API response must lead to cleanup.
owner=$(python3 -c 'import secrets; print(secrets.token_hex(16))')
printf '%s\n' "$owner" > "$work/owner"
trial_tag="Key=TrialId,Value=$owner"
stack_attempted=0
repo_attempted=0
cleanup_cloud() { timeout 30 aws --region "$region" --no-cli-pager "$@"; }
check_guard() {
    local response stack_arn stack_status guard_version
    local rule_arn rule_state schedule target_count function_arn function_state
    response=$(cleanup_cloud cloudformation describe-stacks --stack-name "$guard_name" \
        --query 'Stacks[0].[StackId, StackStatus, Outputs[?OutputKey==`GuardVersion`].OutputValue | [0]]' \
        --output text 2>/dev/null) || return 1
    IFS=$'\t' read -r stack_arn stack_status guard_version <<< "$response"
    [[ "$stack_arn" == "arn:aws:cloudformation:$region:$account:stack/$guard_name/"?* &&
       ( "$stack_status" == CREATE_COMPLETE || "$stack_status" == UPDATE_COMPLETE ) &&
       "$guard_version" == 2 ]] || return 1
    response=$(cleanup_cloud events describe-rule --name "$guard_name" \
        --query '[Arn,State,ScheduleExpression]' --output text 2>/dev/null) || return 1
    IFS=$'\t' read -r rule_arn rule_state schedule <<< "$response"
    [[ "$rule_arn" == "arn:aws:events:$region:$account:rule/$guard_name" &&
       "$rule_state" == ENABLED && "$schedule" == "rate(2 minutes)" ]] || return 1
    target_count=$(cleanup_cloud events list-targets-by-rule --rule "$guard_name" \
        --query "length(Targets[?Arn=='$guard_function_arn'])" --output text 2>/dev/null) || return 1
    [[ "$target_count" =~ ^[1-9][0-9]*$ ]] || return 1
    response=$(cleanup_cloud lambda get-function-configuration --function-name "$guard_name" \
        --query '[FunctionArn,State]' --output text 2>/dev/null) || return 1
    IFS=$'\t' read -r function_arn function_state <<< "$response"
    [[ "$function_arn" == "$guard_function_arn" && "$function_state" == Active ]] || return 1
    cleanup_cloud lambda invoke --function-name "$guard_name" --payload '{"action":"check"}' \
        --cli-binary-format raw-in-base64-out --output json "$work/guard-response.json" \
        > "$work/guard-invoke.json" 2>/dev/null || return 1
    python3 - "$work" 2>/dev/null <<'PYCODE'
import json, sys
from pathlib import Path
work = Path(sys.argv[1])
status = json.loads((work / "guard-invoke.json").read_text())
response = json.loads((work / "guard-response.json").read_text())
if (status.get("StatusCode") != 200 or "FunctionError" in status
        or response.get("ready") is not True or response.get("version") != "2"):
    raise SystemExit(1)
PYCODE
}
require_guard() {
    check_guard || { echo "The Tokyo GPU guard or its alert delivery is not ready. Trial blocked." >&2; exit 5; }
}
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
    local cleanup_status="not needed"
    if (( stack_attempted || repo_attempted )); then
        cleanup_status=complete
    fi
    trap - EXIT
    trap '' INT TERM
    export AWS_MAX_ATTEMPTS=3
    set +e
    if (( stack_attempted )) && ! delete_stack; then
        echo "Verify stack removal: $name" >&2
        if (( repo_attempted )); then
            echo "Retained image for stack recovery. Verify repository removal after the stack is gone: $name" >&2
        fi
        cleanup_status=incomplete
        rc=1
    elif (( repo_attempted )) && ! delete_repository; then
        echo "Verify repository removal: $name" >&2
        cleanup_status=incomplete
        rc=1
    fi
    if (( rc != 0 )); then
        # Notify after attempting cleanup, with no SDK errors or request details in the message.
        AWS_MAX_ATTEMPTS=1 cleanup_cloud sns publish --topic-arn "$guard_topic_arn" \
            --subject "Toyama GPU trial failed" --message "Trial $name failed. Cleanup: $cleanup_status." \
            >/dev/null 2>&1 || echo "GPU trial failure notification could not be sent." >&2
    fi
    exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
require_guard
# Prove that Lambda accepts the capacity provider before uploading the image.
capacity_params=$(python3 - "$vpc" "$subnets" <<'PYCODE'
import json, sys
print(json.dumps([{"ParameterKey": key, "ParameterValue": value}
                  for key, value in zip(("Vpc", "Subnets"), sys.argv[1:], strict=True)]))
PYCODE
)
stack_attempted=1
stack=$(cloud cloudformation create-stack --tags "$trial_tag" "$guard_tag" --stack-name "$name" --capabilities CAPABILITY_IAM \
    --timeout-in-minutes 12 --on-failure DELETE --template-body file://tools/gpu_lambda/smoke.yaml \
    --parameters "$capacity_params" --query StackId --output text)
echo "$stack" > "$work/stack-id"
timeout 850 aws --region "$region" --no-cli-pager cloudformation wait stack-create-complete --stack-name "$stack"
echo "Capacity provider ready. Uploading the trial image."
repo_attempted=1
repo=$(cloud ecr create-repository --tags "$trial_tag" "$guard_tag" --repository-name "$name" --image-tag-mutability IMMUTABLE \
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
require_guard
trial_cloud() {
    local remaining=$((trial_deadline - SECONDS)) rc
    if (( remaining > 0 )); then
        if timeout --signal=KILL "${remaining}s" aws --region "$region" --no-cli-pager "$@"; then
            return 0
        else
            rc=$?
        fi
        if (( SECONDS < trial_deadline && rc != 124 )); then
            return "$rc"
        fi
    fi
    echo "Local 45-minute GPU trial deadline reached." >&2
    return 124
}
# Share one deadline across the update, readiness wait, and all inference attempts.
# The EXIT trap has its own time limit so it can still release resources.
trial_deadline=$((SECONDS + 45 * 60))
trial_cloud cloudformation update-stack --stack-name "$stack" --capabilities CAPABILITY_IAM \
    --use-previous-template --tags "$trial_tag" "$guard_tag" --parameters "$params" --query StackId --output text >/dev/null
trial_cloud cloudformation wait stack-update-complete --stack-name "$stack"
# Managed Instances create $LATEST.PUBLISHED automatically and keep one environment ready.
# A separately published version would compete for the same GPU quota.
# Retry only requests that the service did not admit while preparing the environment.
export AWS_MAX_ATTEMPTS=1
for attempt in {1..24}; do
    check_quota trial_cloud
    if trial_cloud lambda invoke --function-name "$name" --qualifier '$LATEST.PUBLISHED' --cli-read-timeout 330 \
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
    else
        invoke_status=$?
    fi
    if (( invoke_status == 124 )); then
        cat "$work/invoke.err" >&2
        exit 124
    fi
    grep -Eq 'TooManyRequestsException|ResourceNotReadyException' "$work/invoke.err" ||
        { cat "$work/invoke.err" >&2; exit 1; }
    if (( trial_deadline - SECONDS <= 15 )); then
        echo "Local 45-minute GPU trial deadline leaves no time for another retry." >&2
        exit 124
    fi
    sleep 15
done
echo "No ready environment after 24 attempts." >&2
exit 1
