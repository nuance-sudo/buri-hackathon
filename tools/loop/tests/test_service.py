from contextlib import contextmanager
from http.client import HTTPConnection
import json
from pathlib import Path
import sys
import threading

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from tools.loop.server import FixtureServer, seed


@contextmanager
def running_service(state):
    with FixtureServer(state) as service:
        worker = threading.Thread(target=service.serve_forever)
        worker.start()
        try:
            yield HTTPConnection("127.0.0.1", service.server_port, timeout=2)
        finally:
            service.shutdown()
            worker.join()


def get(connection, path):
    connection.request("GET", path)
    response = connection.getresponse()
    return response.status, json.loads(response.read())


def test_unseeded_fixture_is_explicit(tmp_path):
    with running_service(tmp_path) as connection:
        assert get(connection, "/__loop/health") == (200, {"ready": True})
        assert get(connection, "/__loop/fixture") == (503, {"error": "fixture not seeded"})
        connection.close()


def test_seeded_fixture_has_fixed_time_and_distinguishes_missing_from_zero(tmp_path):
    seed(tmp_path)
    with running_service(tmp_path) as connection:
        status, payload = get(connection, "/__loop/fixture")
        connection.close()
    assert status == 200
    assert payload["observedAt"] == "2026-12-01T09:00:00+09:00"
    assert [sample["count"] for sample in payload["samples"]] == [42, 0, None]
