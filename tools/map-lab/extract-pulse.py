"""Python 3 + Shapely 2. Pass the four south-to-north OSM map responses."""
import gzip
import hashlib
import json
import sys
from pathlib import Path

from shapely.geometry import box, LineString, Polygon, mapping
from shapely.geometry.polygon import orient

bounds = [137.206, 36.686, 137.222, 36.709]
area = box(*bounds)
edges = [36.685, 36.6935, 36.699, 36.704, 36.710]
parts, nodes, ways, relations = [], {}, {}, {}
assert len(sys.argv) == len(edges)
for i, path in enumerate(sys.argv[1:]):
    raw = Path(path).read_bytes()
    doc = json.loads(raw)
    b = doc["bounds"]
    bbox = [b[k] for k in ("minlon", "minlat", "maxlon", "maxlat")]
    assert bbox == [137.205, edges[i], 137.223, edges[i+1]]
    parts.append(dict(bbox=bbox, sha256=hashlib.sha256(raw).hexdigest()))
    for e in doc["elements"]:
        table = dict(node=nodes, way=ways, relation=relations)[e["type"]]
        assert table.get(e["id"], e)["version"] == e["version"]
        table[e["id"]] = e

def points(w):
    return [(nodes[n]["lon"], nodes[n]["lat"]) for n in w["nodes"]]

def building(e):
    return e.get("tags", {}).get("building", "no") != "no"

houses, roads, members = [], [], set()

def add(e, poly):
    if not area.covers(poly.representative_point()):
        return
    assert poly.is_valid and poly.area > 0, e["id"]
    tags = e["tags"]
    houses.append([e["type"], e["id"], e["version"], e["timestamp"], tags.get("name"),
                   tags.get("building:levels"), tags.get("height"), mapping(orient(poly))["coordinates"]])

for rel in relations.values():
    if not building(rel) or rel["tags"]["type"] != "multipolygon":
        continue
    outer = [m["ref"] for m in rel["members"] if m["role"] == "outer"]
    inner = [m["ref"] for m in rel["members"] if m["role"] == "inner"]
    assert len(outer) == 1
    members.update(outer + inner)
    add(rel, Polygon(points(ways[outer[0]]), [points(ways[i]) for i in inner]))
for key, w in ways.items():
    kind = w.get("tags", {}).get("highway")
    if kind and kind not in ("proposed", "construction", "steps"):
        line = LineString(points(w)).intersection(area)
        if not line.is_empty and line.geom_type in ("LineString", "MultiLineString"):
            roads.append([key, kind, mapping(line)])
    if building(w) and key not in members:
        ring = points(w)
        assert ring[0] == ring[-1], key
        add(w, Polygon(ring))
out = dict(bounds=bounds, parts=parts, buildings=houses, roads=roads)
data = json.dumps(out, ensure_ascii=False, separators=(",", ":")).encode()
Path("data/map-lab/pulse.json.gz").write_bytes(gzip.compress(data, mtime=0))
print(len(houses), len(roads))
