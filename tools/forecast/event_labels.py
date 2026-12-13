"""Fetch only the two public conference announcements allowed in this trial."""
from datetime import datetime, timezone
from hashlib import sha256
from html.parser import HTMLParser
import json
from urllib.request import HTTPRedirectHandler, build_opener

SOURCES = {"previous": ("2026", "https://burikaigi.dev/2026/"), "current": ("2027", "https://burikaigi.dev/")}


class Announcement(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ignore = 0
        self.words = []

    def handle_starttag(self, tag, attrs):
        if tag in ("style", "script", "svg", "noscript"):
            self.ignore += 1

    def handle_endtag(self, tag):
        if tag in ("style", "script", "svg", "noscript"):
            self.ignore = max(0, self.ignore - 1)

    def handle_data(self, data):
        if not self.ignore:
            self.words.extend(data.split())


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def extract(raw, year):
    parser = Announcement()
    parser.feed(raw.decode("utf-8"))
    text = " ".join(parser.words)
    if "BuriKaigi" not in text or year not in text or "富山国際会議場" not in text:
        raise ValueError("Announcement or venue has changed")
    # Extract a short, versioned public excerpt. The GPU never opens links or acts on text.
    return text[:600]


def fetch():
    notices = {}
    for key, (year, url) in SOURCES.items():
        try:
            with build_opener(NoRedirect()).open(url, timeout=10) as response:
                raw = response.read(512 * 1024 + 1)
                if len(raw) > 512 * 1024:
                    raise ValueError("Announcement too large")
            state = extract(raw, year)
            notices[key] = {"state": state, "source": url, "fetched": datetime.now(timezone.utc).isoformat(),
                            "sha256": sha256(raw).hexdigest()}
        except (ValueError, OSError) as error:
            notices[key] = {"source": url, "error": type(error).__name__}
    return notices


if __name__ == "__main__":
    print(json.dumps(fetch(), ensure_ascii=False))
