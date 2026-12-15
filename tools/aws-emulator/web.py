"""Exercise the Web Functions control plane and its signed loopback listener."""
from contextlib import closing
from hashlib import sha256
import http.client
from io import BytesIO
import json
import os
import socket
import subprocess
from urllib.parse import urlsplit
from pathlib import Path
import re
import sys
import time
from zipfile import ZipFile

from botocore.auth import SigV4Auth
from botocore.awsrequest import AWSRequest

from smoke import STACK, REGION, check_responses, emulator_session, require

FUNCTION = "toyama-web-probe"
ENDPOINT = {"functionName": FUNCTION, "endpointName": "pinned"}
BUCKET = "toyama-web-code"


def wait_for(read, expected):
    for _ in range(60):
        result = read()
        if result["state"] == expected and result.get("updateStatus") != "InProgress":
            require(result.get("updateStatus") != "Failed", "Endpoint update failed")
            return result
        require(result["state"] != "Failed", f"Expected {expected}, got Failed")
        time.sleep(0.5)
    raise TimeoutError(f"Expected {expected}, got {result['state']}")


def revision(s3, role, label):
    # Some Emulator releases don't inject AWS_LAMBDA_HTTP_ENDPOINT. The fallback is
    # exclusive to this small transport probe, never the deployable analytics server.
    script = """
const address = process.env.AWS_LAMBDA_HTTP_ENDPOINT;
const [host, port] = (address || '127.0.0.1:3000').split(':');
require('http').createServer((req, res) => {
  res.end(JSON.stringify({ label: LABEL, method: req.method, path: req.url, injected: Boolean(address) }));
}).listen(Number(port), host);
"""
    data = BytesIO()
    with ZipFile(data, "w") as archive:
        archive.writestr("index.js", script.replace("LABEL", json.dumps(label)))
    key = f"{label}.zip"
    version = s3.put_object(Bucket=BUCKET, Key=key, Body=data.getvalue())["VersionId"]
    return {
        "buildConfig": {
            "codeConfig": {"s3Object": {"bucket": BUCKET, "key": key, "versionId": version}},
            "runtimeConfig": {"runtime": "nodejs24.x"},
        },
        "serviceConfig": {"executionRoleArn": role},
    }


def check_endpoint(web, tls, credentials, revision_id, label):
    endpoint = wait_for(lambda: web.get_web_function_endpoint(**ENDPOINT), "Active")
    require(endpoint["authType"] == "IamAuth" and endpoint["autoDeploymentMode"] == "Disabled",
            "Expected IAM and manual deployment")
    require(endpoint["revisionWeights"] == [{"revisionId": revision_id, "weight": 100}],
            f"Expected 100% traffic on {label}")
    domain = endpoint["domainName"]
    match = re.fullmatch(r"127\.0\.0\.1:([1-9][0-9]{0,4})", domain)
    require(match and int(match[1]) <= 65535, "Blocked Web Function outside the Emulator listener")
    request = AWSRequest(method="GET", url=f"https://{domain}/health",
                         headers={"X-Amz-Content-SHA256": sha256(b"").hexdigest()})
    SigV4Auth(credentials, "lambda", REGION).add_auth(request)
    with closing(http.client.HTTPSConnection("127.0.0.1", int(match[1]), context=tls, timeout=15)) as conn:
        conn.request("GET", "/health", headers=dict(request.headers))
        response = conn.getresponse()
        require(response.status == 200, f"Signed GET expected 200, got {response.status}")
        body = json.load(response)
    flag = body.pop("injected")
    require(body == {"label": label, "method": "GET", "path": "/health"},
            f"Expected GET /health on {label}")
    print(f"Signed GET /health: expected={label}, actual={body['label']}, HTTP 200, weight=100", flush=True)
    print("Runtime AWS_LAMBDA_HTTP_ENDPOINT:", "present" if flag else "NOT PROVIDED; probe used loopback fallback")


def verify(client, tls, credentials):
    s3, web = client("s3"), client("lambda-web")
    s3.create_bucket(Bucket=BUCKET)
    s3.put_bucket_versioning(Bucket=BUCKET, VersioningConfiguration={"Status": "Enabled"})
    role = client("iam").create_role(RoleName=FUNCTION, AssumeRolePolicyDocument=json.dumps({
        "Version": "2012-10-17", "Statement": [{"Action": "sts:AssumeRole", "Effect": "Allow",
                                                "Principal": {"Service": "lambda.amazonaws.com"}}],
    }))["Role"]["Arn"]
    print("CreateWebFunction: nodejs24.x, HomeRegion, IamAuth, manual deployment", flush=True)
    created = web.create_web_function(
        functionName=FUNCTION, revisionConfig=revision(s3, role, "r1"),
        endpointConfig={"endpointName": ENDPOINT["endpointName"], "endpointType": "HomeRegion",
                        "authType": "IamAuth", "autoDeploymentMode": "Disabled"},
    )
    first = created["revision"]["revisionId"]
    check_endpoint(web, tls, credentials, first, "r1")
    second = web.create_web_function_revision(functionName=FUNCTION, **revision(s3, role, "r2"))["revisionId"]
    require(second != first, "Revision IDs must differ")
    wait_for(lambda: web.get_web_function_revision(functionName=FUNCTION, revisionId=second), "Active")
    print("Created r2; fixed endpoint must still serve r1", flush=True)
    check_endpoint(web, tls, credentials, first, "r1")
    for target, label in [(second, "r2"), (first, "r1")]:
        web.update_web_function_endpoint(**ENDPOINT, autoDeploymentMode="Disabled",
                                         revisionWeights=[{"revisionId": target, "weight": 100}])
        check_endpoint(web, tls, credentials, target, label)


def verify_zip(bundle, bucket, port, directory, keys):
    # Run the actual ZIP with the checked Emulator credentials and no inherited AWS settings.
    entry = bundle / "index.js"
    with ZipFile(bundle / "analytics-web.zip") as archive:
        entry.write_bytes(archive.read("index.js"))
    base = {
        "PATH": os.environ["PATH"], "HOME": str(bundle), "SNAPSHOT_BUCKET": bucket,
        "AWS_CONFIG_FILE": os.devnull, "AWS_SHARED_CREDENTIALS_FILE": os.devnull,
        "AWS_EC2_METADATA_DISABLED": "true", "AWS_REGION": REGION,
        "AWS_ENDPOINT_URL_S3": f"https://127.0.0.1:{port}",
        "AWS_ACCESS_KEY_ID": keys.access_key, "AWS_SECRET_ACCESS_KEY": keys.secret_key,
        "NODE_EXTRA_CA_CERTS": str(directory / "ca.pem"),
        "ALLOWED_ORIGIN": "http://127.0.0.1:4174",
    }
    denied = subprocess.run(["node", entry], env=base, capture_output=True, timeout=10)
    require(denied.returncode != 0 and b"requires a Lambda runtime" in denied.stderr,
            "Expected the ZIP to reject startup outside the runtime")
    # The previous API checks already selected v2. Keep v1 pinned for a second run.
    for version in ("v2", "v1"):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            address = listener.getsockname()
        env = {**base, "AWS_LAMBDA_HTTP_ENDPOINT": f"127.0.0.1:{address[1]}",
               "AWS_LAMBDA_METADATA_API": f"127.0.0.1:{port}", "AWS_LAMBDA_METADATA_TOKEN": "synthetic"}
        if version == "v1":
            env["SNAPSHOT_VERSION"] = version
        print(f"Local Node.js ZIP + Emulator S3: expecting {version}", flush=True)
        process = subprocess.Popen(["node", entry], env=env, cwd=bundle)
        try:
            for _ in range(100):
                require(process.poll() is None, "Local ZIP failed to start")
                try:
                    with socket.create_connection(address, timeout=1):
                        break
                except ConnectionRefusedError:
                    time.sleep(0.1)
            else:
                raise TimeoutError("Local ZIP failed to listen")
            check_responses(urlsplit("http://" + env["AWS_LAMBDA_HTTP_ENDPOINT"]), None, version)
        finally:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


if __name__ == "__main__":
    factory, context, keys = emulator_session(int(sys.argv[1]), Path(sys.argv[2]), signing=True)
    if sys.argv[3] == "web-revisions":
        verify(factory, context, keys)
    elif sys.argv[3] == "web-local-s3":
        stack = factory("cloudformation").describe_stacks(StackName=STACK)["Stacks"][0]
        bucket = next(o["OutputValue"] for o in stack["Outputs"] if o["OutputKey"] == "SnapshotBucketName")
        verify_zip(Path(sys.argv[4]), bucket, int(sys.argv[1]), Path(sys.argv[2]), keys)
    else:
        raise SystemExit("Unknown web test")
