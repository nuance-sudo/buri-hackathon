"""Replay only the checked-in synthetic requests against an isolated Tokyo Web Function."""
import argparse
from contextlib import closing
from hashlib import sha256
from http.client import HTTPSConnection
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from time import monotonic

import boto3
from botocore.auth import SigV4Auth
from botocore.awsrequest import AWSRequest
from botocore.config import Config

REGION = "ap-northeast-1"


def requests(source, reverse, limit):
    args = ["node", str(Path(__file__).with_name("bench.mjs")), "requests"]
    if reverse:
        args.append("--reverse")
    batch = subprocess.check_output(args).splitlines()
    if not 0 < len(batch) <= limit or source.splitlines() != batch:
        raise ValueError("Expected the complete synthetic requests within LFM_MAX_REQUESTS")
    for row in batch:
        payload = json.loads(row)
        if (set(payload) != {"history", "text", "reverse"} or payload["reverse"] is not reverse
                or not isinstance(payload["history"], list) or not isinstance(payload["text"], str)):
            raise ValueError("Unexpected request schema")
    return batch


def endpoint(session, arn, revision):
    match = re.fullmatch(r"arn:aws:lambda:ap-northeast-1:\d{12}:web-function/(kanburi-lfm-[a-f0-9]{12})/endpoint/probe", arn)
    if not match:
        raise ValueError("Expected the Tokyo experiment EndpointArn")
    config = Config(ignore_configured_endpoint_urls=True, retries={"total_max_attempts": 1})
    web = session.client("lambda-web", config=config)
    ep = web.get_web_function_endpoint(functionName=match[1], endpointName="probe")
    if (ep["endpointArn"] != arn or ep["authType"] != "IamAuth" or ep["endpointType"] != "HomeRegion"
            or ep["state"] != "Active" or ep.get("updateStatus") in ("Failed", "InProgress")
            or ep["revisionWeights"] != [{"revisionId": revision, "weight": 100}]
            or not re.fullmatch(r"[a-z0-9-]+\.[a-z0-9-]+\.lambda-web\.ap-northeast-1\.on\.aws", ep["domainName"])):
        raise ValueError("Expected an active, pinned IAM endpoint")
    return ep["domainName"]


def invoke(host, body, credentials):
    headers = {"Content-Type": "application/json", "X-Amz-Content-SHA256": sha256(body).hexdigest()}
    request = AWSRequest(method="POST", url=f"https://{host}/choose", data=body, headers=headers)
    SigV4Auth(credentials, "lambda", REGION).add_auth(request)
    start = monotonic()
    with closing(HTTPSConnection(host, timeout=100)) as connection:
        connection.request("POST", "/choose", body=body, headers=dict(request.headers))
        response = connection.getresponse()
        if response.status != 200:
            raise RuntimeError(f"HTTP {response.status}, stopped without retry")
        result = json.load(response)
    return {**result, "elapsedMs": round((monotonic() - start) * 1000, 2)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reverse", action="store_true")
    options = parser.parse_args()
    inputs = requests(sys.stdin.buffer.read(), options.reverse, int(os.environ["LFM_MAX_REQUESTS"]))
    profile = os.environ["CONVERSATION_PROFILE"]
    if not profile or profile == "default":
        raise ValueError("Use a dedicated CONVERSATION_PROFILE")
    client = boto3.Session(profile_name=profile, region_name=REGION)
    domain = endpoint(client, os.environ["LFM_ENDPOINT_ARN"], os.environ["LFM_REVISION"])
    for item in inputs:
        reply = invoke(domain, item, client.get_credentials().get_frozen_credentials())
        print(json.dumps(reply, ensure_ascii=False), flush=True)
