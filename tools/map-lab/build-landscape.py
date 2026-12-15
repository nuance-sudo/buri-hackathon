"""Python 3 + Shapely 2. Four map responses followed by the full canal and river relations."""
from collections import Counter
import gzip
import json
from pathlib import Path
import sys

from shapely import get_parts, make_valid, union_all
from shapely.geometry import LineString, Polygon, box, mapping
from shapely.geometry.polygon import orient
from shapely.ops import polygonize

extent = box(*json.load(gzip.open("data/map-lab/pulse.json.gz"))["bounds"])
# Keep the full Kansui Park beyond the northern building boundary.
park_extent = extent.union(box(137.2105, 36.7089, 137.2147, 36.7121))
features = []
water = []
assert len(sys.argv) == 7
elements = {}
for path in sys.argv[1:5]:
    for e in json.loads(Path(path).read_bytes())["elements"]:
        elements[e["type"], e["id"]] = e


def points(index, way):
    return [(index["node", i]["lon"], index["node", i]["lat"]) for i in way["nodes"]]


def add(e, kind, geometry):
    boundary = park_extent if e["id"] in (338875394, 2596158) else extent
    clipped = make_valid(geometry).intersection(boundary)
    for part in get_parts(clipped):
        if kind == "channel":
            if part.geom_type != "LineString" or part.length < 0.00002:
                continue
        elif part.geom_type != "Polygon" or part.area < 1e-11:
            continue
        else:
            part = orient(part)
            if kind == "water":
                water.append(part)
        features.append(dict(kind=kind, osm=f'{e["type"]}/{e["id"]}', version=e["version"],
                             name=e["tags"].get("name", ""), geometry=mapping(part)))


for key, path in [(2596158, sys.argv[5]), (9431253, sys.argv[6]), (8369820, None)]:
    index = elements if not path else {(e["type"], e["id"]): e for e in json.loads(Path(path).read_bytes())["elements"]}
    rel = index["relation", key]
    groups = {}
    for role in ("outer", "inner"):
        lines = [LineString(points(index, index["way", m["ref"]])) for m in rel["members"] if m["role"] == role]
        groups[role] = union_all(list(polygonize(lines)))
        assert not lines or not groups[role].is_empty
    add(rel, "water", groups["outer"].difference(groups["inner"]))

channels = []
for (typ, key), e in elements.items():
    if typ != "way":
        continue
    t = e.get("tags", {})
    if t.get("leisure") in ("park", "garden") or t.get("natural") == "water" or t.get("waterway") == "riverbank":
        xy = points(elements, e)
        assert xy[0] == xy[-1]
        add(e, "park" if "leisure" in t else "water", Polygon(xy))
    elif t.get("waterway") in ("river", "canal", "stream") and not t.get("tunnel"):
        channels.append(e)
mask = union_all(water).buffer(0.00001)
for e in channels:
    add(e, "channel", LineString(points(elements, e)).difference(mask))
print(Counter(f["kind"] for f in features))
print(Counter(f["name"] for f in features))
Path("data/map-lab/landscape.json").write_text(json.dumps(features, separators=(",", ":"), ensure_ascii=False)+"\n")
