"""Classify only the allowlisted public announcements. Never send ledger data."""

import json
import os
import re
from urllib.error import HTTPError
from urllib.request import Request, build_opener

from .event_labels import NoRedirect, SOURCES, fetch

MODEL = "gpt-6-luna"
QUESTIONS = {
    "setting": ("会場の環境は？ 記載がなければ unknown を選ぶ。", {
        "indoor": "屋内の建物・競技場",
        "outdoor": "屋根のない屋外",
        "covered": "屋根がある開放通路や半屋外の広場",
        "unknown": "不明",
    }),
    "format": ("来場者の参加形式は？ 記載がなければ unknown を選ぶ。", {
        "seated": "指定の席で観覧する",
        "walk_in": "自由に入退場して見て回る",
        "unknown": "不明",
    }),
}


def decision_request(state):
    """Build one OpenAI Decisions request."""
    return {
        "model": MODEL,
        "input": state,
        "questions": [
            {
                "type": "choice", "name": key, "instructions": text,
                "choices": [
                    {"value": value, "description": description}
                    for value, description in options.items()
                ],
            }
            for key, (text, options) in QUESTIONS.items()
        ],
    }


def read_api_key(arn):
    import boto3
    from botocore.config import Config

    config = Config(connect_timeout=2, read_timeout=3, retries={"total_max_attempts": 1})
    client = boto3.client("secretsmanager", config=config)
    value = client.get_secret_value(SecretId=arn)["SecretString"].strip()
    if value.startswith(("{", '"')):
        value = json.loads(value)
    key = value["OPENAI_API_KEY"] if isinstance(value, dict) else value
    if isinstance(key, str):
        key = key.strip()
    if not isinstance(key, str) or not re.fullmatch(r"[!-~]+", key):
        raise ValueError("Invalid API key")
    return key


def classify(text, key):
    if not isinstance(text, str) or not text.strip() or len(text) > 600:
        raise ValueError("Invalid excerpt")
    request = Request(
        "https://api.openai.com/v1/decisions",
        data=json.dumps(decision_request(text), ensure_ascii=False).encode(),
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + key},
        method="POST",
    )
    with build_opener(NoRedirect()).open(request, timeout=6) as response:
        raw = response.read(65537)
        if len(raw) > 65536:
            raise ValueError("Oversize event classification")
        answers = json.loads(raw)["answers"]
    if not isinstance(answers, list) or len(answers) != len(QUESTIONS):
        raise ValueError("Incomplete event classification")
    labels = {}
    for answer in answers:
        name = answer["name"]
        if (answer["type"] != "choice" or name not in QUESTIONS or name in labels or
                answer["choice"] not in QUESTIONS[name][1]):
            raise ValueError("Invalid event classification")
        labels[name] = answer["choice"]
    return labels


def classify_pair(arn):
    notices = fetch()
    if not all(notices[name].get("state") for name in SOURCES):
        raise ValueError("Missing public announcement")
    key = read_api_key(arn)
    labels = {name: classify(notices[name]["state"], key) for name in SOURCES}
    sources = {name: {k: notices[name][k] for k in ("source", "fetched", "sha256")} for name in SOURCES}
    return {"model": MODEL, "labels": labels, "sources": sources}


def failure_status(error):
    # Never pass through messages, request data, response text or unrecognized codes.
    if not isinstance(error, HTTPError):
        return {"status": "classification_failed", "http_status": None}
    result = {"status": "classification_failed", "http_status": error.code}
    try:
        with error:
            code = json.loads(error.read(8192))["error"]["code"]
        if code in ("invalid_api_key", "ip_not_authorized", "insufficient_quota",
                    "model_not_found", "permission_denied", "rate_limit_exceeded"):
            result["reason"] = code
    except (ValueError, KeyError, TypeError, OSError):
        pass
    return result


def check_connection(arn):
    """Explicit synthetic test. The caller cannot supply arbitrary input."""
    if not arn:
        return {"status": "disabled"}
    try:
        key = read_api_key(arn)
    except Exception:
        return {"status": "secret_unavailable"}
    try:
        labels = classify("架空の屋内劇場で演奏会を開催します。観客は指定席で鑑賞します。", key)
    except Exception as error:
        return failure_status(error)
    return {"status": "classified", "model": MODEL, "labels": labels}


if __name__ == "__main__":
    try:
        result = {"status": "classified", "classification": classify_pair(os.environ["OPENAI_SECRET_ARN"])}
    except Exception as error:
        result = failure_status(error)
    print(json.dumps(result))
