"""Serial acquisition and immutable Bronze storage for original bytes."""
import gzip
import hashlib
import io
import json
import re
import time
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path, PurePosixPath
from tempfile import NamedTemporaryFile
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zipfile import ZipFile

from .contracts import read_json

USER_AGENT = "ToyamaPulsePipeline/1.0 (+https://github.com/nuance-sudo/buri-hackathon/issues/8)"
CAMERA = "https://toyama-ai.com/toyama_aicamera"
GTFS = "https://api.gtfs-data.jp/v2"
GTFS_FEED = f"{GTFS}/organizations/chitetsu/feeds/chitetsushinaidensha"
JMA = "https://www.data.jma.go.jp"
OBS_DL = f"{JMA}/risk/obsdl/show/table"
OBS_FORMATS = {"obsdl": "cp932"}
INVENTORY_NOTE = "Hash of sorted input paths and SHA-256 digests; null denotes a missing original."


def digest(data):
    return hashlib.sha256(data).hexdigest()


def file_digest(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, allow_nan=False, indent=2) + "\n").encode()


def write_bytes(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
    try:
        temporary.write_bytes(data)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def write_json(path, value):
    write_bytes(path, json_bytes(value))


def child(root, relative):
    if not relative or PurePosixPath(relative).is_absolute() or ".." in PurePosixPath(relative).parts:
        raise ValueError(f"Expected relative input path: {relative!r}")
    return Path(root) / relative


def segment(value):
    if not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9._-]*", value):
        raise ValueError(f"Invalid source identifier or version: {value!r}")
    return value


class HttpClient:
    def __init__(self, interval=2.0, opener=urlopen, sleep=time.sleep):
        if interval < 0:
            raise ValueError("Request interval must be nonnegative")
        self.interval, self.opener, self.sleep = interval, opener, sleep
        self.requested = False

    def fetch(self, url, *, form=None):
        if self.requested:
            self.sleep(self.interval)
        self.requested = True
        data = urlencode(form).encode("ascii") if form is not None else None
        request = Request(url, data, {"User-Agent": USER_AGENT, "Accept-Encoding": "identity"})
        try:
            with self.opener(request, timeout=60) as response:
                status = response.status
                payload = response.read() if status == 200 else None
                if payload is not None and response.headers.get("Content-Encoding", "").lower() == "gzip":
                    payload = gzip.decompress(payload)
        except HTTPError as error:
            status, payload = error.code, None
            error.close()
            if status != 404:
                raise RuntimeError(f"HTTP {status} for {url}") from error
        if status not in (200, 404):
            raise RuntimeError(f"HTTP {status} for {url}")
        return status, payload


def validate_payload(data, encoding, path):
    if not data or data.removeprefix(b"\xef\xbb\xbf").lstrip().startswith(b"<"):
        raise ValueError(f"Empty or HTML response for {path}")
    if encoding:
        data.decode("utf-8-sig" if encoding == "utf-8" else encoding)
    if path.endswith(".json"):
        json.loads(data)
    if path.endswith(".zip"):
        with ZipFile(io.BytesIO(data)) as archive:
            names = set(archive.namelist())
            required = {"feed_info.txt", "agency.txt", "routes.txt", "stops.txt", "trips.txt", "stop_times.txt"}
            if not required <= names or not names & {"calendar.txt", "calendar_dates.txt"} or archive.testzip():
                raise ValueError(f"Invalid GTFS archive: {path}")


@dataclass
class BronzeBatch:
    root: Path
    index: dict

    @staticmethod
    def object_path(root, source, version, path):
        return child(root / "originals" / segment(source) / segment(version), path)

    def read(self, source, path):
        receipt = self._receipts[(source, path)]
        if receipt["http_status"] == 404:
            return None
        data = self.object_path(self.root, source, receipt["dataset_version"], path).read_bytes()
        if digest(data) != receipt["content_sha256"]:
            raise ValueError(f"Original hash mismatch: {source}/{path}")
        return data

    def __post_init__(self):
        self._receipts = {(row["source_id"], row["object_path"]): row for row in self.index["receipts"]}

    def json(self, source, path):
        return json.loads(self.read(source, path))


class Collector:
    def __init__(self, root, contracts, sources, client):
        self.root, self.contracts, self.sources, self.client = Path(root), contracts, sources, client
        self.receipts = {}

    def add(self, source, path, *, url=None, file=None, encoding=None, missing=False, options=None, form=None):
        info = self.sources[source]
        version = info["dataset_version"]
        target = BronzeBatch.object_path(self.root, source, version, path)
        sidecar = child(self.root / "receipts" / segment(source) / segment(version), path + ".json")
        source_url = url or info["source_url"]
        acquisition = json.dumps(options or {}, ensure_ascii=False, sort_keys=True)
        cached = read_json(sidecar) if sidecar.exists() else None
        if cached:
            expected = (source, version, path, source_url, encoding, acquisition, info["data_classification"])
            fields = ("source_id", "dataset_version", "object_path", "source_url", "encoding", "ingestion_options",
                      "data_classification")
            if tuple(cached[key] for key in fields) != expected:
                raise ValueError(f"Conflicting acquisition receipt for {path}")
        if file is not None or missing:
            status, data = (404, None) if missing else (200, Path(file).read_bytes())
        elif cached:
            status = cached["http_status"]
            data = target.read_bytes() if status == 200 else None
        else:
            status, data = self.client.fetch(source_url, form=form)
        if data is not None:
            validate_payload(data, encoding, path)
        sha = digest(data) if data is not None else None
        if cached and (cached["http_status"], cached["content_sha256"]) != (status, sha):
            raise ValueError(f"Conflicting original within {source} {version}: {path}")
        if target.exists() and (data is None or digest(target.read_bytes()) != sha):
            raise ValueError(f"Conflicting original within {source} {version}: {path}")
        timestamp = info.get("fetched_at_jst") or datetime.now(self.contracts.tz).isoformat(timespec="microseconds")
        receipt = cached or dict(
            source_id=source, dataset_version=version, object_path=path, source_url=source_url,
            fetched_at_jst=timestamp, http_status=status, content_sha256=sha, encoding=encoding,
            ingestion_options=acquisition, data_classification=info["data_classification"],
        )
        receipt = self.contracts.tables["bronze_receipt"].canonical(receipt)
        key = source, version, path
        if key in self.receipts and self.receipts[key] != receipt:
            raise ValueError(f"Conflicting acquisition receipt for {path}")
        if data is not None and not target.exists():
            write_bytes(target, data)
        if not cached:
            write_json(sidecar, receipt)
        self.receipts[key] = receipt
        return data

    def complete(self, index):
        receipts = [self.receipts[key] for key in sorted(self.receipts)]
        index = dict(index, sources=self.sources, receipts=receipts)
        write_json(self.root / "bronze_batch.json", index)
        return BronzeBatch(self.root, index)


def ingest_fixture(source, collector_root, contracts):
    sources = read_json(source / "sources.json")
    if any(info["data_classification"] != "synthetic_fixture" for info in sources.values()):
        raise ValueError("Fixture ingestion requires synthetic classification")
    collector = Collector(collector_root, contracts, sources, None)

    def put(identity, path, encoding="utf-8", missing=False):
        return collector.add(identity, path, file=child(source, path), encoding=encoding, missing=missing)

    put("locations", "locations.json")
    put("clock", "calendar.json")
    put("events", "events.json")
    put("schedule-catalog", "transit/catalog.json")
    config = read_json(source / "weather/config.json")
    primary = config["primary_source_id"]
    put(primary, "weather/config.json")
    put(primary, "weather/primary.csv", OBS_FORMATS["obsdl"])
    # The v1 fixture includes a synthetic stand-in for the unverified feed.
    put("weather-auxiliary", "weather/config.json")
    put("weather-auxiliary", "weather/auxiliary.csv", "cp932")
    pedestrian = read_json(source / "pedestrian/receipts.json")
    if any(r["http_status"] not in (200, 404) for r in pedestrian):
        raise ValueError("Unsupported pedestrian acquisition status")
    statuses = {}
    for receipt in pedestrian:
        path, status = receipt["path"], receipt["http_status"]
        if statuses.setdefault(path, status) != status:
            raise ValueError(f"Conflicting acquisition receipt for {path}")
        put("passages", path, "cp932", status == 404)
    feeds = read_json(source / "transit/catalog.json")["feeds"]
    for feed in feeds:
        directory = f"transit/{feed['directory']}"
        feed["files"] = sorted(path.relative_to(source).as_posix()
                               for path in child(source, directory).glob("*.txt"))
        for path in feed["files"]:
            put(feed["source_id"], path)
    return collector.complete(dict(
        source_format="anonymous-text-fixture", pedestrian=pedestrian, feeds=feeds,
        weather=[dict(source_id=primary, path="weather/primary.csv", format="obsdl",
                      station_name=config.get("station_name")),
                 dict(source_id="weather-auxiliary", path="weather/auxiliary.csv", format="auxiliary",
                      date_jst=config["auxiliary_date_jst"], station_id=config["auxiliary_station_id"])],
        primary_weather_source_id=primary, primary_weather_station_id=config["station_id"],
    ))


def select_gtfs(payload, day):
    catalog = json.loads(payload)
    if catalog["code"] != 200 or not isinstance(catalog["body"], list):
        raise ValueError("Invalid GTFS v2 catalog")
    tram = [row for row in catalog["body"] if (row["organization_id"], row["feed_id"])
            == ("chitetsu", "chitetsushinaidensha")]
    candidates = [row for row in tram if row["file_from_date"] <= day <= row["file_to_date"]]
    if not candidates:
        return None
    latest = max(row["file_from_date"] for row in candidates)
    return min((row for row in candidates if row["file_from_date"] == latest), key=lambda row: row["file_uid"])


def daily_url(day, camera):
    date.fromisoformat(day)
    yyyy, mm, _ = day.split("-")
    return f"{CAMERA}/csv/{camera}/{yyyy}/{mm}/{camera}_{day.replace('-', '')}.csv"


def ingest_real(config_path, collector_root, contracts, *, include_auxiliary=False, client=None):
    config_path = Path(config_path)
    config = read_json(config_path)
    for entry in config["weather"]:
        kind = entry["format"]
        if kind != "obsdl":
            raise ValueError(f"Unsupported weather format {kind!r}; only 'obsdl' is accepted")
    version = config["dataset_version"]
    sources = {}

    def register(key, domain, name, url, classification, license_note, source_version=version):
        sources[key] = dict(domain=domain, source_name=name, source_url=url, data_classification=classification,
                            dataset_version=source_version, attribution_text=name, license_note=license_note)

    def master(key, domain, classification):
        item = config[key]
        register(key, domain, item["source_name"], item["source_url"], classification,
                 item["license_note"], item.get("dataset_version", version))
        return collector.add(key, {"clock": "calendar", "locations": "locations", "events": "events"}[key] + ".json",
                             file=child(config_path.parent, item["path"]), encoding="utf-8")

    collector = Collector(collector_root, contracts, sources, client or HttpClient())
    location_bytes = master("locations", "location", "estimated")
    calendar_bytes = master("clock", "calendar", "administrative_plan")
    master("events", "event", "scheduled")
    events = config["events"]
    register("event-venues", "location", events["source_name"], events["source_url"], "estimated",
             events["license_note"], events.get("dataset_version", version))
    collector.add("event-venues", "events.json", file=child(config_path.parent, events["path"]), encoding="utf-8")
    calendar = json.loads(calendar_bytes)
    locations = json.loads(location_bytes)
    camera_ids = {row["location_id"] for row in locations["cameras"]}
    register("passages", "pedestrian", "富山市 AI カメラ人流データ", CAMERA, "observed",
             "富山市 利用条件 https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html")
    register("schedule-catalog", "transit", "GTFSデータリポジトリ", GTFS_FEED, "scheduled", "CC0 1.0")
    register("weather-primary", "weather", "気象庁 富山地方気象台", JMA, "observed",
             "気象庁利用規約 https://www.jma.go.jp/jma/kishou/info/coment.html")
    station = config.get("primary_weather_station_id", "47607")
    pedestrian = []
    for day in sorted(set(config.get("pedestrian_dates", calendar["dates"]))):
        for camera in sorted(set(config.get("camera_ids", camera_ids))):
            if camera not in camera_ids:
                raise ValueError(f"Unknown pedestrian camera {camera}")
            path = f"pedestrian/{camera}_{day}.csv"
            data = collector.add("passages", path, url=daily_url(day, camera), encoding="cp932")
            pedestrian.append(dict(location_id=camera, date_jst=day, path=path, http_status=404 if data is None else 200))

    feeds = {}
    for day in sorted(set(calendar["dates"])):
        date.fromisoformat(day)
        url = f"{GTFS}/files?" + urlencode(dict(pref=16, target_date=day))
        payload = collector.add("schedule-catalog", f"transit/catalog/{day}.json", url=url, encoding="utf-8")
        if payload is None:
            raise ValueError(f"GTFS catalog was not found for {day}")
        selected = select_gtfs(payload, day)
        if selected is None:
            continue
        uid = segment(selected["file_uid"])
        if uid in feeds:
            continue
        source = f"schedule-{uid}"
        url = f"{GTFS_FEED}/files/feed.zip?" + urlencode(dict(uid=uid))
        register(source, "transit", "富山地方鉄道市内電車", url, "scheduled", "CC0 1.0", uid)
        path = f"transit/{uid}.zip"
        if collector.add(source, path, url=url) is None:
            raise ValueError(f"Selected GTFS ZIP was not found: {uid}")
        feeds[uid] = dict(uid=uid, source_id=source, path=path,
                          start=selected["file_from_date"], end=selected["file_to_date"])

    weather = []
    for entry in config["weather"]:
        kind = entry["format"]
        encoding = OBS_FORMATS[kind]
        path = f"weather/{segment(entry['id'])}.csv"
        form = entry.get("form")
        url = entry.get("url") or OBS_DL
        file = child(config_path.parent, entry["path"]) if "path" in entry else None
        if file is None and not form:
            raise ValueError("Supply the JMA obsdl POST form or a downloaded original")
        result = collector.add("weather-primary", path, url=url, file=file, encoding=encoding,
                               options=dict(format=kind, form=form, station_name=entry.get("station_name")), form=form)
        if result is not None:
            weather.append(dict(source_id="weather-primary", path=path, format=kind, station_name=entry.get("station_name")))
    if not weather:
        raise ValueError("No primary JMA weather files")
    if include_auxiliary:
        register("weather-auxiliary", "weather", "AI カメラサイト補助気象", CAMERA, "unverified",
                 "出所と再配布条件は未確認")
        for day in sorted(set(config.get("auxiliary_dates", calendar["dates"]))):
            path = f"weather/auxiliary_{day}.csv"
            if collector.add("weather-auxiliary", path, url=daily_url(day, "weather"), encoding="cp932") is not None:
                weather.append(dict(source_id="weather-auxiliary", path=path, format="auxiliary",
                                    date_jst=day, station_id="toyama-ai-auxiliary"))
    return collector.complete(dict(source_format="toyama-public-data", pedestrian=pedestrian, feeds=list(feeds.values()),
                                   weather=weather, primary_weather_source_id="weather-primary",
                                   primary_weather_station_id=station))


def ingest(source, root, contracts, *, include_auxiliary=False):
    source = Path(source)
    if source.is_dir():
        return ingest_fixture(source, root, contracts)
    return ingest_real(source, root, contracts, include_auxiliary=include_auxiliary)
