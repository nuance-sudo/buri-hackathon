"""Offline snapshot preparation. Python 3 + Shapely 2. Run at repository root."""
from pathlib import Path
from hashlib import sha256
import json
import sys

from shapely import STRtree
from shapely.geometry import Polygon, LineString, mapping
from shapely.geometry.polygon import orient
from shapely.ops import unary_union

osm_file, topo_file, dest = map(Path, sys.argv[1:])
osm, topo = [json.loads(f.read_bytes()) for f in (osm_file, topo_file)]
assert not topo.get("transform"), "Expected absolute TopoJSON coordinates"
zones = {}
for g in topo["objects"]["town"]["geometries"]:
    name = g["properties"]["S_NAME"]
    if not name.startswith("総曲輪"):
        continue
    assert g["type"] == "Polygon" and len(g["arcs"]) == 1
    ring = []
    for i in g["arcs"][0]:
        arc = topo["arcs"][i] if i >= 0 else topo["arcs"][~i][::-1]
        assert not ring or ring[-1] == arc[0]
        ring.extend(arc[1:] if ring else arc)
    zones[name] = orient(Polygon(ring))
assert set(zones) == {"総曲輪"+n+"丁目" for n in "一二三四"}
area = unary_union(list(zones.values()))
nodes = {e["id"]: [e["lon"],e["lat"]] for e in osm["elements"] if e["type"]=="node"}
out = {"osm_sha256": sha256(osm_file.read_bytes()).hexdigest(),
       "topo_sha256": sha256(topo_file.read_bytes()).hexdigest(),
       "query_bounds": osm["bounds"], "zones": {n:mapping(p) for n,p in zones.items()},
       "roads": [], "buildings": []}
polys = []
for w in osm["elements"]:
    if w["type"] != "way":
        continue
    tags = w.get("tags", {})
    points = [nodes[i] for i in w["nodes"]]
    if tags.get("highway") and tags["highway"] not in ("steps","construction","proposed"):
        line = LineString(points).intersection(area.buffer(.00006))
        if line.geom_type in ("LineString","MultiLineString") and not line.is_empty:
            out["roads"].append([w["id"],tags["highway"],mapping(line)])
    if not tags.get("building") or tags["building"] == "no":
        continue
    assert len(points)>=4 and points[0]==points[-1]
    p = orient(Polygon(points))
    if not area.covers(p.representative_point()):
        continue
    assert p.is_valid
    town = max(zones, key=lambda n: p.intersection(zones[n]).area)
    out["buildings"].append([w["id"],w["version"],w["timestamp"],town,tags.get("name"),
                             tags.get("building:levels"),tags.get("height"),list(p.exterior.coords)])
    polys.append(p)
index = STRtree(polys)
for i,p in enumerate(polys):
    for j in index.query(p):
        if j>i:
            assert p.intersection(polys[j]).area < 1e-11, "Check overlapping buildings"
dest.write_text(json.dumps(out,ensure_ascii=False,separators=(",",":"))+"\n",encoding="utf-8")
print(len(polys), "buildings,", len(out["roads"]), "roads")
