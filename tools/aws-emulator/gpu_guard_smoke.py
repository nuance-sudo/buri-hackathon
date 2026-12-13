"""Exercise the watchdog against a disposable stack, with no GPU or email."""
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import shutil
import sys
from tempfile import TemporaryDirectory, mkdtemp

import run
from smoke import ACCOUNT, emulator_session, require

sys.path.insert(0, str(run.ROOT))
from tools.gpu_lambda import guard


def verify(client):
    cfn, ecr, sns, sqs, ec2 = (client(service) for service in ("cloudformation", "ecr", "sns", "sqs", "ec2"))
    name = "toyama-gpu-1234567890ac"
    tags = [{"Key": "TrialId", "Value": "a" * 32}, {"Key": "ToyamaGpuGuard", "Value": "v1"}]
    template = json.dumps({"Description": guard.DESCRIPTION, "Resources": {"Dummy": {"Type": "AWS::S3::Bucket"}}})
    ref = cfn.create_stack(StackName=name, TemplateBody=template, Tags=tags)["StackId"]
    wait = {"Delay": 1, "MaxAttempts": 20}
    cfn.get_waiter("stack_create_complete").wait(StackName=ref, WaiterConfig=wait)
    topic = sns.create_topic(Name=guard.TOPIC)["TopicArn"]
    queue = sqs.create_queue(QueueName="guard-test")["QueueUrl"]
    arn = sqs.get_queue_attributes(QueueUrl=queue, AttributeNames=["QueueArn"])["Attributes"]["QueueArn"]
    policy = {"Version": "2012-10-17", "Statement": [{
        "Effect": "Allow", "Principal": {"Service": "sns.amazonaws.com"}, "Action": "sqs:SendMessage",
        "Resource": arn, "Condition": {"ArnEquals": {"aws:SourceArn": topic}},
    }]}
    sqs.set_queue_attributes(QueueUrl=queue, Attributes={"Policy": json.dumps(policy)})
    sns.subscribe(TopicArn=topic, Protocol="sqs", Endpoint=arn)
    require(not guard.ready(sns, topic), "A queue must not count as a confirmed email.")
    now = datetime.now(timezone.utc)
    require(guard.first_launch(ec2, ACCOUNT, name, now) is None, "Unexpected managed GPU.")
    # Exercise the clock storage and SNS path without launching any instances.
    repo = ecr.create_repository(repositoryName=name, tags=tags)["repository"]["repositoryArn"]
    start = now - timedelta(minutes=20)
    launch = now - timedelta(minutes=12)
    ecr.tag_resource(resourceArn=repo, tags=[{"Key": "ToyamaGpuLaunch", "Value": launch.isoformat()}])
    trial = {"StackName": name, "Tags": tags, "LastUpdatedTime": start}
    require(guard.trial_clock(ecr, ec2, ACCOUNT, trial, now) == (launch, repo, False),
            "The saved clock was not recovered.")
    guard.sweep(cfn, ecr, sns, topic, now, ec2)
    require(cfn.describe_stacks(StackName=ref)["Stacks"][0]["StackStatus"] == "CREATE_COMPLETE",
            "Unexpected cleanup of a fresh stack.")
    guard.sweep(cfn, ecr, sns, topic, now + timedelta(minutes=65), ec2)
    cfn.get_waiter("stack_delete_complete").wait(StackName=ref, WaiterConfig=wait)
    messages = sqs.receive_message(QueueUrl=queue, WaitTimeSeconds=5).get("Messages", [])
    require(any(name in json.loads(message["Body"])["Message"] for message in messages), "Missing SNS alert.")
    print("PASS GPU guard: protected fresh trial, deleted expired trial, received SNS via SQS.")


if __name__ == "__main__":
    run.ARTIFACTS.mkdir(parents=True, exist_ok=True)
    harness = run.Verification(Path(mkdtemp(prefix="guard-", dir=run.ARTIFACTS)))
    print(f"GPU guard evidence: {harness.artifact}")
    with TemporaryDirectory(prefix="guard-") as directory:
        work = Path(directory)
        binary = shutil.which(os.environ.get("AWS_EMULATOR_BIN") or "aws-emulator") or "aws-emulator"
        emulator = harness.start("emulator", [binary, "--bind", run.BIND, "--port", "0",
                                             "--auth", "on", "--telemetry", "off"], run.child_env(work))
        try:
            port, run_dir = harness.health(emulator, work)
            verify(emulator_session(port, run_dir, region="ap-northeast-1")[0])
        finally:
            run.stop(emulator)
