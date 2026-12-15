"""Provision and exercise the analytics API on AWS Emulator's loopback endpoint."""

import argparse
import configparser
import http.client
import json
import os
from pathlib import Path
import re
import ssl
from urllib.parse import urlencode, urlsplit

import boto3
from botocore.config import Config


STACK = "ToyamaPulseApiStack"
ACCOUNT = "000000000000"
REGION = "us-east-1"
POINTER = "snapshots/current.json"
CODE_KEY = "analytics-api.zip"


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def emulator_session(port, directory, *, region=REGION, signing=False):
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
    session = boto3.Session(aws_access_key_id=key, aws_secret_access_key=secret, region_name=region)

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
    tls = ssl.create_default_context(cafile=str(ca_file))
    if signing:
        return client, tls, session.get_credentials().get_frozen_credentials()
    return client, tls


def deploy(client, cloudformation, template, bundle):
    s3 = client("s3")
    code_bucket = "toyama-pulse-emulator-code"
    s3.create_bucket(Bucket=code_bucket)
    s3.put_object(Bucket=code_bucket, Key=CODE_KEY, Body=bundle.read_bytes())
    cloudformation.create_stack(
        StackName=STACK,
        TemplateBody=template.read_text(encoding="utf-8"),
        Capabilities=["CAPABILITY_IAM"],
        Parameters=[
            {"ParameterKey": "CodeBucket", "ParameterValue": code_bucket},
            {"ParameterKey": "CodeKey", "ParameterValue": CODE_KEY},
        ],
    )
    try:
        cloudformation.get_waiter("stack_create_complete").wait(
            StackName=STACK, WaiterConfig={"Delay": 2, "MaxAttempts": 45},
        )
    except Exception:
        for event in cloudformation.describe_stack_events(StackName=STACK)["StackEvents"]:
            if event["ResourceStatus"].endswith("FAILED"):
                print(event["LogicalResourceId"], event.get("ResourceStatusReason", ""))
        raise


def publish(client, bucket, directory):
    s3 = client("s3")
    for path in sorted((directory / "snapshots").rglob("*.json")):
        key = path.relative_to(directory).as_posix()
        if key != POINTER:
            s3.put_object(Bucket=bucket, Key=key, Body=path.read_bytes(), ContentType="application/json")
    s3.put_object(Bucket=bucket, Key=POINTER, Body=(directory / POINTER).read_bytes(),
                  ContentType="application/json")
    print(f"Published {directory.name} and then updated {POINTER}")


def api_request(endpoint, tls, method, path, status, query=None):
    require(endpoint.hostname == "127.0.0.1" and endpoint.port, "Expected a loopback API")
    if tls is None:
        require(endpoint.scheme == "http", "Expected local HTTP server")
        connection = http.client.HTTPConnection(endpoint.hostname, endpoint.port, timeout=30)
    else:
        connection = http.client.HTTPSConnection(endpoint.hostname, endpoint.port, timeout=30, context=tls)
    target = endpoint.path.rstrip("/") + path
    if query:
        target += "?" + urlencode(query)
    try:
        connection.request(method, target)
        response = connection.getresponse()
        body = response.read()
        print(f"{method} {path} {urlencode(query or {})} -> {response.status}")
        if response.status != status:
            print(body.decode("utf-8", errors="replace"))
            raise SystemExit(f"Expected HTTP {status}, got {response.status}")
        require(response.getheader("content-type") == "application/json; charset=utf-8",
                "Expected a JSON response.")
        if status == 405:
            require(response.getheader("allow") == "GET", "Missing Allow: GET.")
        require(response.getheader("cache-control") == "no-store", "Missing no-store.")
        require(response.getheader("access-control-allow-origin") == "http://127.0.0.1:4174",
                "Missing configured CORS origin.")
        return json.loads(body), response.getheader("x-snapshot-version")
    finally:
        connection.close()


def check_api(client, tls, step, outputs, snapshots):
    endpoint = urlsplit(client("apigatewayv2").get_api(ApiId=outputs["ApiId"])["ApiEndpoint"])
    require(
        endpoint.scheme == "https" and endpoint.port and endpoint.netloc == f"127.0.0.1:{endpoint.port}"
        and not (endpoint.query or endpoint.fragment),
        f"Blocked an API Gateway invoke endpoint outside the Emulator TLS listener (scheme={endpoint.scheme}).",
    )

    version = None if step == "api-unseeded" else "v1" if step == "api-v1" else "v2"
    if version:
        publish(client, outputs["SnapshotBucketName"], snapshots / version)
    check_responses(endpoint, tls, version)


def check_responses(endpoint, tls, version):
    def get(path, status=200, query=None):
        return api_request(endpoint, tls, "GET", path, status, query)

    def error(path, status, code, query=None, method="GET"):
        body, version = api_request(endpoint, tls, method, path, status, query)
        require(body["error"]["code"] == code and version is None, f"Expected {code}: {body}")

    if version is None:
        error("/health", 503, "SNAPSHOT_UNAVAILABLE")
        error("/locations", 503, "SNAPSHOT_UNAVAILABLE")
        return

    body, header = get("/health")
    require(body == {
        "status": "ok", "snapshotVersion": version, "sourceMode": "s3",
        "timezone": "Asia/Tokyo", "crs": "EPSG:4326",
    } and header == version, f"Incorrect health response: {body}")
    body, header = get("/locations", query={"locationType": "camera", "areaId": "SYN_A"})
    require(header == version and [row["locationId"] for row in body["items"]] == ["SYN_CAM_01", "SYN_CAM_02"]
            and body["timezone"] == "Asia/Tokyo" and body["crs"] == "EPSG:4326" and body["provenance"]
            and body["dataClassification"] == "synthetic_fixture", "Unexpected location response.")
    expected_name = "Synthetic CAM 01" if version == "v1" else "Synthetic CAM 01 v2"
    require(body["items"][0]["displayName"] == expected_name, "Expected the published display name.")
    print(f"Snapshot {version}: {expected_name}")
    context, header = get("/location-context", query={"locationId": "SYN_CAM_01", "radiusM": "500"})
    require(header == version and len(context["items"]) == 1 and len(context["items"][0]["populationSeries"]) == 5
            and context["items"][0]["urban"]["censusNearestVolumeStatus"] == "r3_local_observed"
            and context["parkingFacilities"][0]["id"] == "SYN_PARK_01", "Invalid urban context.")
    meshes, header = get("/mesh-profiles")
    values = [row["populationTotal"] for row in meshes["items"]]
    require(header == version and None in values and (0 if version == "v1" else 7) in values,
            "Expected the mesh data from the selected snapshot version.")
    transit, header = get("/transit-stop-hourly", query={"date": "2026-05-04", "stopId": "SYN_STOP_01"})
    hours = {row["hourJst"]: row for row in transit["items"]}
    require(header == version and len(hours) == 24 and hours[10]["scheduledDepartures"] == 0
            and hours[11]["scheduledDepartures"] == 2 and hours[11]["feedVersion"] == "SYN_SPECIAL"
            and hours[11]["validityStatus"] == "valid", "Invalid holiday GTFS schedule.")
    outside, header = get("/transit-stop-hourly", query={"date": "2025-05-01"})
    require(header == version and len(outside["items"]) == 72 and all(
        row["scheduledDepartures"] is None and row["validityStatus"] == "outside_feed_validity"
        for row in outside["items"]
    ), "The API reused a feed outside its validity.")
    access, header = get("/location-tram-access", query={"cameraLocationId": "SYN_CAM_01", "maxDistanceMeters": "200"})
    require(header == version and len(access["items"]) == 1 and access["items"][0]["stopLocationId"] == "SYN_STOP_01"
            and access["items"][0]["distanceRank"] == 1
            and abs(access["items"][0]["distanceMeters"] - 111.2) < 0.1
            and any("毎分80 m" in note for note in access["notes"]), "Invalid straight-line tram access.")
    network, header = get("/transit-network")
    require(header == version and len(network["items"]) == 1 and network["items"][0]["networkId"] == "SYN_TRAM"
            and len(network["items"][0]["segments"]) == 2 and network["provenance"], "Invalid TRAM network.")
    for path, query in [
        ("/transit-stop-hourly", {"date": "2026-02-30"}),
        ("/location-tram-access", [("maxDistanceMeters", "0"), ("maxDistanceMeters", "200")]),
        ("/transit-network", {"unknown": "1"}),
    ]:
        error(path, 400, "INVALID_QUERY_PARAMETER", query)
        error(path, 405, "METHOD_NOT_ALLOWED", method="POST")
    monthly, header = get("/pedestrian-counts", query={"month": "2026-05"})
    slots = {(day["observedDateJst"], hour): (count, quality)
             for day in monthly["items"] if day["locationId"] == "SYN_CAM_01"
             for hour, count, quality, _notice in day["hours"]}
    require(header == version and all(day["observedDateJst"].startswith("2026-05-") for day in monthly["items"])
            and [slots[(f"2026-05-0{day}", 10)] for day in (2, 3, 4)] == [
                (None, "missing_source_file"), (0, "all_zero_unannotated"), (15, "ok"),
            ], "Incorrect monthly map response")
    error("/pedestrian-counts", 400, "INVALID_QUERY_PARAMETER", {"month": "2026-05", "locationId": "SYN_CAM_01"})
    if version == "v2":
        return

    profiles, _ = get("/pedestrian-profiles", query={"locationId": "SYN_CAM_01", "calendarDayType": "weekday"})
    require(profiles["items"] and all(row["calendarDayType"] == "weekday" for row in profiles["items"]),
            "Incorrect weekday profiles.")
    days, _ = get("/pedestrian-dates", query={"locationId": "SYN_CAM_01", "dateFrom": "2026-05-02", "dateTo": "2026-05-04"})
    require(days["items"][0]["totalPassingCount"] is None and days["items"][1]["totalPassingCount"] == 0
            and days["items"][2]["isNationalHoliday"], "Daily summary lost zero, missing, or calendar fields.")
    weather, _ = get("/weather-hourly", query={"dateFrom": "2026-05-04", "dateTo": "2026-05-04"})
    require(weather["items"] and all(row["isPrimarySource"] for row in weather["items"]), "Expected primary weather.")
    events, _ = get("/events", query={"dateFrom": "2026-05-04", "dateTo": "2026-05-04"})
    require(len(events["items"]) == 1 and events["items"][0]["eventId"] == "SYN_EVT_01", "Expected synthetic event.")
    for path, query in [
        ("/pedestrian-profiles", {"calendarDayType": "holiday"}), ("/pedestrian-dates", {"dateFrom": "2026-02-30"}),
        ("/weather-hourly", {"includeAuxiliary": "yes"}), ("/events", {"dateFrom": "2026-05-05", "dateTo": "2026-05-04"}),
        ("/location-context", {"radiusM": "100"}), ("/mesh-profiles", [("minLon", "1"), ("minLon", "2")]),
    ]:
        error(path, 400, "INVALID_QUERY_PARAMETER", query)
        error(path, 405, "METHOD_NOT_ALLOWED", method="POST")

    body, header = get("/pedestrian-counts", query={
        "locationId": "SYN_CAM_01", "dateFrom": "2026-05-02", "dateTo": "2026-05-04", "hourJst": "10",
    })
    require(header == version and [
        (row["observedDateJst"], row["passingCount"], row["qualityFlag"]) for row in body["items"]
    ] == [
        ("2026-05-02", None, "missing_source_file"),
        ("2026-05-03", 0, "all_zero_unannotated"),
        ("2026-05-04", 15, "ok"),
    ] and any("延べ通過カウント" in note for note in body["notes"]), "Incorrect pedestrian response.")
    error("/pedestrian-counts", 400, "INVALID_QUERY_PARAMETER", {"hourJst": "25"})
    error("/pedestrian-counts", 400, "INVALID_QUERY_PARAMETER", {"unknown": "1"})
    error("/pedestrian-counts", 400, "INVALID_QUERY_PARAMETER", [("hourJst", "10"), ("hourJst", "10")])
    error("/unknown", 404, "NOT_FOUND")
    error("/health", 405, "METHOD_NOT_ALLOWED", method="POST")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("check", choices=("deploy", "api-unseeded", "api-v1", "api-version-switch"))
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--run-dir", type=Path, required=True)
    parser.add_argument("--template", type=Path, required=True)
    parser.add_argument("--zip", type=Path, required=True)
    parser.add_argument("--snapshots", type=Path, required=True)
    args = parser.parse_args()
    client, tls = emulator_session(args.port, args.run_dir)

    cloudformation = client("cloudformation")
    if args.check == "deploy":
        deploy(client, cloudformation, args.template, args.zip)
    else:
        stack = cloudformation.describe_stacks(StackName=STACK)["Stacks"][0]
        outputs = {item["OutputKey"]: item["OutputValue"] for item in stack["Outputs"]}
        check_api(client, tls, args.check, outputs, args.snapshots)
    print(f"PASS {args.check}")


if __name__ == "__main__":
    main()
