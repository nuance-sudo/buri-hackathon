"""Run from repo root with Shapely 2 and the GTFS ZIP in toyama_tram_network.sourceUrl."""
import csv
import gzip
import io
import json
import math
import sys
import zipfile
from collections import defaultdict
from pathlib import Path

from shapely import STRtree, get_parts, union_all
from shapely.affinity import scale
from shapely.geometry import Point, Polygon, shape

reference = Path("data/reference")
network = json.loads((reference / "toyama_tram_network.json").read_text())
archive = zipfile.ZipFile(sys.argv[1])


def table(name):
    with io.TextIOWrapper(archive.open(name + ".txt"), encoding="utf-8-sig") as f:
        return list(csv.DictReader(f))


def sec(value):
    h, m, s = map(int, value.split(":"))
    return h * 3600 + m * 60 + s


def xy(row, prefix):
    return [round(float(row[prefix + "_lon"]), 7), round(float(row[prefix + "_lat"]), 7)]


for name in ["feed_info", "calendar", "calendar_dates", "stops", "routes"]:
    with open(f"data/samples/chitetsu-tram-gtfs/{name}.txt", encoding="utf-8-sig") as f:
        assert table(name) == list(csv.DictReader(f)), name
info = table("feed_info")[0]
lines, calls, patterns, runs = defaultdict(list), defaultdict(list), {}, []
for r in sorted(table("shapes"), key=lambda x: int(x["shape_pt_sequence"])):
    lines[r["shape_id"]].append(xy(r, "shape_pt"))
stops = {r["stop_id"]: xy(r, "stop") for r in table("stops")}
for r in sorted(table("stop_times"), key=lambda x: int(x["stop_sequence"])):
    assert r["arrival_time"] == r["departure_time"]
    calls[r["trip_id"]].append((stops[r["stop_id"]], sec(r["departure_time"])))
for r in table("trips"):
    key = r["shape_id"]
    line = lines[key]
    indices, times = [], []
    for point, t in calls[r["trip_id"]]:
        # Match repeated coordinates in travel order, including return loops.
        i = min(range(indices[-1]+1 if indices else 0, len(line)), key=lambda j: math.dist(line[j], point))
        assert math.dist(line[i], point) < 0.000005
        indices.append(i)
        times.append(t)
    assert len(times) >= 2 and times == sorted(times)
    assert patterns.setdefault(key, [line, indices]) == [line, indices]
    runs.append([key, r["service_id"], times])
assert len(runs) == 723 and len(patterns) == 17

# Work in local metres. Retain only nearby sections outside mapped footprints.
raw = json.load(gzip.open("data/map-lab/pulse.json.gz"))
def metres(g):
    return scale(g, xfact=89300, yfact=111000, origin=(0, 0))


blocks = STRtree([metres(Polygon(r[7][0], r[7][1:])) for r in raw["buildings"]])
roads = [(kind, metres(shape(g))) for _, kind, g in raw["roads"]
         if kind in {"footway", "pedestrian", "path", "residential", "unclassified"}]
paths = {}
for camera in json.loads((reference / "toyama_ai_camera_locations.json").read_text())["cameras"]:
    p = metres(Point(camera["longitude"], camera["latitude"]))
    area = p.buffer(85)
    mask = union_all(blocks.geometries[blocks.query(area)]).buffer(0.5)
    options = []
    for kind, line in roads:
        if not area.intersects(line):
            continue
        for part in get_parts(line.intersection(area).difference(mask)):
            if part.geom_type == "LineString" and part.length >= 15:
                penalty = 25 if kind in {"residential", "unclassified"} else 0
                options.append((part.distance(p) + penalty, part))
    paths[camera["location_id"]] = [
        [[round(x/89300, 7), round(y/111000, 7)] for x, y in g.coords]
        for _, g in sorted(options, key=lambda v: v[0])[:4]]
print({k: len(v) for k, v in paths.items()})
assert len(paths) == 27 and all(paths.values())
out = dict(uid=network["datasetVersion"], start=info["feed_start_date"], end=info["feed_end_date"],
           exceptions={r["date"]: r["service_id"] for r in table("calendar_dates") if r["exception_type"] == "1"},
           patterns=patterns, runs=runs, paths=paths)
Path("data/map-lab/motion.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":"))+"\n")
