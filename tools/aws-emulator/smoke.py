"""Provision and exercise the spike on AWS Emulator's loopback endpoint."""

import argparse
import configparser
import http.client
import json
import os
from pathlib import Path
import re
import ssl
from urllib.parse import urlsplit

import boto3
from botocore.config import Config


STACK = "ToyamaEmulatorSpike"
ACCOUNT = "000000000000"
REGION = "us-east-1"
TEMPLATE = Path(__file__).parent / "cdk.out" / f"{STACK}.template.json"


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def emulator_session(port, directory):
    require(1 <= port <= 65535, "Use an Emulator port between 1 and 65535.")
    ca_file = directory / "ca.pem"
    credentials_file = directory / "emulator_credentials"
    require(
        ca_file.is_file() and credentials_file.is_file(),
        "Start AWS Emulator with authentication enabled and select its current run directory.",
    )
    credentials = configparser.ConfigParser(interpolation=None)
    credentials.read(credentials_file)
    key = credentials.get("default", "aws_access_key_id", fallback="")
    secret = credentials.get("default", "aws_secret_access_key", fallback="")
    require(
        re.fullmatch(r"EMULATOR[0-9A-F]{12}", key) and re.fullmatch(r"[0-9A-F]{40}", secret),
        "The selected credentials do not match the AWS Emulator run-key format.",
    )

    for name in list(os.environ):
        if name.startswith("AWS_"):
            del os.environ[name]
    os.environ.update(
        AWS_CONFIG_FILE=os.devnull,
        AWS_SHARED_CREDENTIALS_FILE=os.devnull,
        AWS_EC2_METADATA_DISABLED="true",
    )
    endpoint = f"https://127.0.0.1:{port}"
    session = boto3.Session(aws_access_key_id=key, aws_secret_access_key=secret, region_name=REGION)

    def check_destination(request, **_kwargs):
        target = urlsplit(request.url)
        if (target.scheme, target.netloc) != ("https", f"127.0.0.1:{port}"):
            raise RuntimeError("Blocked an SDK request outside the AWS Emulator endpoint.")

    def client(service):
        sdk_client = session.client(
            service,
            endpoint_url=endpoint,
            verify=str(ca_file),
            config=Config(
                inject_host_prefix=False,
                proxies={},
                s3={"addressing_style": "path"},
                connect_timeout=3,
                read_timeout=30,
                retries={"total_max_attempts": 1},
            ),
        )
        sdk_client.meta.events.register("before-send.*.*", check_destination)
        return sdk_client

    account = client("sts").get_caller_identity()["Account"]
    require(account == ACCOUNT, "Unexpected AWS account.")
    print(f"STS account: {account}")
    return client, ssl.create_default_context(cafile=str(ca_file))


def deploy(cloudformation, template):
    require(template.is_file(), "Run npm run synth before deploy.")
    cloudformation.create_stack(
        StackName=STACK,
        TemplateBody=template.read_text(encoding="utf-8"),
        Capabilities=["CAPABILITY_IAM"],
    )
    cloudformation.get_waiter("stack_create_complete").wait(
        StackName=STACK, WaiterConfig={"Delay": 2, "MaxAttempts": 45},
    )


def check_s3(client, bucket):
    key = "synthetic/pulse.txt"
    expected = b"toyama-pulse-spike\n"
    s3 = client("s3")
    s3.put_object(Bucket=bucket, Key=key, Body=expected)
    with s3.get_object(Bucket=bucket, Key=key)["Body"] as body:
        require(body.read() == expected, "S3 GetObject returned different bytes.")


def check_lambda(client, function):
    response = client("lambda").invoke(
        FunctionName=function, Payload=b'{"rawPath":"/direct"}',
    )
    with response["Payload"] as body:
        result = json.load(body)
    require(
        response["StatusCode"] == 200 and not response.get("FunctionError")
        and result.get("statusCode") == 200
        and json.loads(result["body"]) == {
            "marker": "toyama-pulse-spike", "path": "/direct", "method": None,
        },
        "Lambda Invoke did not return the expected handler result.",
    )


def check_gateway(client, tls, api_id):
    endpoint = urlsplit(client("apigatewayv2").get_api(ApiId=api_id)["ApiEndpoint"])
    require(
        endpoint.hostname == "127.0.0.1" and endpoint.port
        and endpoint.scheme in ("http", "https")
        and not (endpoint.username or endpoint.password or endpoint.query or endpoint.fragment),
        "Blocked an API Gateway invoke endpoint outside loopback.",
    )
    if endpoint.scheme == "https":
        connection = http.client.HTTPSConnection(
            endpoint.hostname, endpoint.port, timeout=10, context=tls,
        )
    else:
        connection = http.client.HTTPConnection(endpoint.hostname, endpoint.port, timeout=10)
    try:
        connection.request("GET", f"{endpoint.path.rstrip('/')}/health")
        response = connection.getresponse()
        require(response.status == 200, f"API Gateway GET /health returned HTTP {response.status}.")
        require(
            json.load(response) == {"marker": "toyama-pulse-spike", "path": "/health", "method": "GET"},
            "API Gateway returned a different Lambda proxy payload.",
        )
    finally:
        connection.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("check", choices=("deploy", "s3", "lambda", "gateway"))
    parser.add_argument("--port", type=int, default=9297)
    parser.add_argument("--run-dir", type=Path)
    parser.add_argument("--template", type=Path, default=TEMPLATE)
    args = parser.parse_args()
    run_dir = args.run_dir or Path.home() / ".aws" / "emulator" / str(args.port)
    client, tls = emulator_session(args.port, run_dir)

    cloudformation = client("cloudformation")
    if args.check == "deploy":
        deploy(cloudformation, args.template)
    else:
        stack = cloudformation.describe_stacks(StackName=STACK)["Stacks"][0]
        outputs = {item["OutputKey"]: item["OutputValue"] for item in stack["Outputs"]}
        if args.check == "s3":
            check_s3(client, outputs["BucketName"])
        elif args.check == "lambda":
            check_lambda(client, outputs["FunctionName"])
        else:
            check_gateway(client, tls, outputs["ApiId"])
    print(f"PASS {args.check}")


if __name__ == "__main__":
    main()
