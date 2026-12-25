"""No AWS, credentials, or network required."""
from hashlib import sha256
import json
from pathlib import Path
import subprocess
from unittest import TestCase
from unittest.mock import Mock, patch

from botocore.credentials import Credentials
import invoke

HOST = "example.b7t.lambda-web.ap-northeast-1.on.aws"
ARN = "arn:aws:lambda:ap-northeast-1:000000000000:web-function/kanburi-lfm-abcdef123456/endpoint/probe"
BODY = json.dumps({"text": "前日は？", "history": [], "reverse": False}, ensure_ascii=False).encode()


class Replay(TestCase):
    @patch("invoke.subprocess.check_output", return_value=BODY)
    def test_synthetic_batch_only(self, _):
        self.assertEqual(invoke.requests(BODY, False, 1), [BODY])
        for payload, reverse, limit in [(BODY, False, 0), (BODY, True, 1), (BODY + b"\n{}", False, 2)]:
            with self.assertRaises(ValueError):
                invoke.requests(payload, reverse, limit)

    def test_repository_batches(self):
        for reverse in (True, False):
            cmd = ["node", str(Path(__file__).with_name("bench.mjs")), "requests"]
            data = subprocess.check_output(cmd + (["--reverse"] if reverse else []))
            self.assertEqual(invoke.requests(data, reverse, 1000), data.splitlines())

    def test_target_pinned(self):
        session = Mock()
        ep = dict(endpointArn=ARN, authType="IamAuth", state="Active", endpointType="HomeRegion",
                  revisionWeights=[dict(revisionId="v1", weight=100)], domainName=HOST)
        session.client.return_value.get_web_function_endpoint.return_value = ep
        self.assertEqual(invoke.endpoint(session, ARN, "v1"), HOST)
        for key, value in [("authType", "ApplicationManaged"), ("domainName", HOST + ".example"),
                           ("revisionWeights", []), ("endpointArn", ARN + "x")]:
            with patch.dict(ep, {key: value}), self.assertRaises(ValueError):
                invoke.endpoint(session, ARN, "v1")

    @patch("invoke.HTTPSConnection")
    def test_signature_and_stop_on_failure(self, https):
        credentials = Credentials("example", "test", "synthetic")
        conn = https.return_value
        response = conn.getresponse.return_value
        response.status = 200
        response.read.return_value = b'{"choice":"A"}'
        result = invoke.invoke(HOST, BODY, credentials)
        self.assertEqual(result["choice"], "A")
        self.assertGreaterEqual(result["elapsedMs"], 0)
        args, kwargs = conn.request.call_args
        self.assertEqual(args, ("POST", "/choose"))
        self.assertEqual(kwargs["body"], BODY)
        self.assertEqual(kwargs["headers"]["X-Amz-Content-SHA256"], sha256(BODY).hexdigest())
        self.assertIn("/ap-northeast-1/lambda/aws4_request", kwargs["headers"]["Authorization"])
        self.assertEqual(kwargs["headers"]["X-Amz-Security-Token"], "synthetic")
        response.status = 429
        with self.assertRaises(RuntimeError):
            invoke.invoke(HOST, BODY, credentials)
        self.assertEqual(conn.request.call_count, 2)
