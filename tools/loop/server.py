"""Loopback-only fixture service. Not the product API or data contract."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import threading
from urllib.request import HTTPRedirectHandler, ProxyHandler, build_opener

HERE = Path(__file__).resolve().parent
FIXTURE = HERE / "fixture.json"
UI = {
    "/": (HERE / "ui/index.html", "text/html; charset=utf-8"),
    "/app.mjs": (HERE / "ui/app.mjs", "text/javascript; charset=utf-8"),
    "/display.mjs": (HERE / "ui/display.mjs", "text/javascript; charset=utf-8"),
}


def atomic_write(path, value):
    temp = path.with_name(path.name + ".tmp")
    temp.write_bytes(value)
    temp.replace(path)


def seed(state):
    state.mkdir(parents=True, exist_ok=True)
    atomic_write(state / "fixture.json", FIXTURE.read_bytes())


class FixtureServer(ThreadingHTTPServer):
    def __init__(self, state, port=0, shutdown_token=None, log=None):
        self.state = state
        self.shutdown_token = shutdown_token
        self.log = log
        super().__init__(("127.0.0.1", port), Handler)

    @property
    def url(self):
        return f"http://127.0.0.1:{self.server_port}"


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, body=b"", content_type="application/json"):
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        if self.server.log is None:
            super().log_message(fmt, *args)
        else:
            print(fmt % args, file=self.server.log, flush=True)

    def has_control_token(self):
        token = self.server.shutdown_token
        return token and self.headers.get("X-Loop-Token") == token

    def do_GET(self):
        if self.path == "/__loop/control" and self.has_control_token():
            self.reply(200)
        elif self.path == "/__loop/health":
            self.reply(200, b'{"ready":true}')
        elif self.path == "/__loop/fixture":
            try:
                raw = (self.server.state / "fixture.json").read_bytes()
            except FileNotFoundError:
                self.reply(503, b'{"error":"fixture not seeded"}')
            else:
                self.reply(200, raw)
        elif self.path in UI:
            path, content_type = UI[self.path]
            self.reply(200, path.read_bytes(), content_type)
        else:
            self.reply(404, b'{"error":"not found"}')

    def do_POST(self):
        if self.path == "/__loop/shutdown" and self.has_control_token():
            self.reply(200)
            threading.Thread(target=self.server.shutdown, daemon=True).start()
        else:
            self.reply(404)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def opener():
    """Never send control requests through a proxy or on a redirect."""
    return build_opener(ProxyHandler({}), NoRedirect())


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("state", type=Path)
    parser.add_argument("port", type=int)
    args = parser.parse_args()
    token = (args.state / "shutdown-token").read_text()
    with FixtureServer(args.state, args.port, token) as service:
        atomic_write(args.state / "port", str(service.server_port).encode())
        print(service.url, flush=True)
        service.serve_forever()
