"""Build the urban-structure Gold extension from the normalized Bronze inputs."""
import argparse
import csv
import errno
import json
import math
import re
from collections import Counter, defaultdict
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory

from .contracts import load_table_contract, read_json
from .mesh_plus import join_static_features_as_of, meters_per_degree, timestamp
from .spark_runtime import typed_value

TABLE = "gold_location_urban_structure"
RADII = (250, 500)
CRS = "EPSG:4326"
PEDESTRIAN = {"footway", "pedestrian", "steps", "path"}


def compact_json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def load_contract(path):
    return load_table_contract(path, TABLE, read_json(Path(path) / "type-mappings.json"))


def project(point, longitude, latitude, scales):
    return (point[0] - longitude) * scales[0], (point[1] - latitude) * scales[1]


def pair(record):
    return record["longitude"], record["latitude"]


def distance(a, b):
    return math.hypot(*project(pair(b), *pair(a), meters_per_degree(a["latitude"])))


def _place_rank(place):
    confidence = place["confidence"] if place["confidence"] is not None else -1
    name_key = place["nameKey"] if place["nameKey"] is not None else -1
    return -confidence, place["id"], *pair(place), place["group"], name_key


def deduplicate(places):
    seen = set()
    groups = defaultdict(list)
    for place in sorted(places, key=_place_rank):
        key = place["nameKey"], place["group"]
        discard = place["id"] in seen or (
            key[0] is not None and any(distance(other, place) <= 15 for other in groups[key])
        )
        seen.add(place["id"])
        if not discard and key[0] is not None:
            groups[key].append(place)
        yield place, discard


def clip_segment_length(start, end, radius):
    """Intersect the line's interval inside the disk with the segment's interval."""
    x, y = start
    dx, dy = end[0] - x, end[1] - y
    square = dx * dx + dy * dy
    if not square:
        return 0.0
    center = -(x * dx + y * dy) / square
    cross = x * dy - y * dx
    reach = radius * radius - cross * cross / square
    if reach <= 0:
        return 0.0
    half = math.sqrt(reach / square)
    return max(0, min(1, center + half) - max(0, center - half)) * math.sqrt(square)


def _road_metrics(roads, radius):
    lengths = defaultdict(float)
    total = pedestrian = 0.0
    for road_class, points in roads:
        length = sum(clip_segment_length(a, b, radius) for a, b in zip(points, points[1:]))
        if length:
            lengths[road_class] += length
            total += length
            if road_class in PEDESTRIAN:
                pedestrian += length
    composition = ",".join(f"{compact_json(key)}:{lengths[key]:.3f}" for key in sorted(lengths))
    return {
        "road_total_length_m": total,
        "road_density_km_per_km2": total * 1000 / (math.pi * radius * radius),
        "road_pedestrian_length_m": pedestrian,
        "road_pedestrian_ratio": pedestrian / total if total else None,
        "road_length_by_class_json": "{" + composition + "}",
    }


def _census_metrics(sections, radius):
    matched = [section for distance_m, _, section in sections if distance_m <= radius]
    nearest_distance, section_id, nearest = sections[0] if sections else (None, None, {})
    hourly = nearest.get("hourly")
    peak_volume, peak_hour = None, None
    if hourly is not None:
        measured = [(hourly[hour], -hour) for hour in range(7, 19) if hourly[hour] is not None]
        if measured:
            peak_volume, inverse_hour = max(measured)
            peak_hour = -inverse_hour
    return {
        "census_survey_year": 2021,
        "census_matched_section_count": len(matched),
        "census_observed_section_count": sum(section["observed"] is True for section in matched),
        "census_nearest_section_id": section_id,
        "census_nearest_distance_m": nearest_distance,
        "census_nearest_observed": nearest.get("observed"),
        "census_nearest_volume_status": nearest.get("volumeStatus"),
        "census_nearest_observation_hours": nearest.get("observationHours"),
        "census_nearest_volume_12h": nearest.get("volume12h"),
        "census_nearest_volume_24h": nearest.get("volume24h"),
        "census_nearest_congestion_ratio": nearest.get("congestion"),
        "census_nearest_lanes": nearest.get("lanes"),
        "census_nearest_road_width_m": nearest.get("roadWidth"),
        "census_nearest_sidewalk_width_m": nearest.get("sidewalkWidth"),
        "census_nearest_has_tram_track": nearest.get("tram"),
        "census_nearest_peak_hour_jst": peak_hour,
        "census_nearest_peak_hour_volume": peak_volume,
        "census_nearest_hourly_json": compact_json(hourly) if hourly is not None else None,
    }


def _read_census(root):
    path = root / "census.csv"
    if path.is_file():
        with path.open(encoding="utf-8", newline="") as source:
            return [{key: value if key == "id" else json.loads(value) for key, value in row.items()}
                    for row in csv.DictReader(source)]
    return read_json(root / "census.json")


def _unique_ids(rows):
    if "" in rows or len(set(rows)) != len(rows):
        raise ValueError("Missing or duplicate urban input ID")


def _validate_inputs(manifest, cameras, places, roads, census, parking, crs):
    reference = date.fromisoformat(manifest["stat_reference_date"])
    start = date.fromisoformat(manifest["valid_from_date"])
    end = manifest["valid_until_date"]
    if (
        crs != CRS or not cameras or len(parking) != 4
        or not all(manifest[key] for key in ("source_id", "dataset_version"))
        or start < reference or timestamp(manifest["published_at_jst"]).date() < reference
        or (end is not None and date.fromisoformat(end) <= start)
    ):
        raise ValueError("Invalid urban input coverage or snapshot metadata")
    _unique_ids([camera["location_id"] for camera in cameras])
    for items in (roads, census, parking):
        _unique_ids([row["id"] for row in items])
    coordinates = [pair(p) for p in cameras + places + census + parking]
    for road in roads:
        if len(road["coordinates"]) < 2 or not re.fullmatch(r"[a-z][a-z0-9_]*", road["roadClass"]):
            raise ValueError("Invalid urban road geometry or class")
        coordinates.extend(road["coordinates"])
    if any(not (abs(lon) <= 180 and abs(lat) < 90) for lon, lat in coordinates):
        raise ValueError("Invalid urban longitude or latitude")
    if any(not p["id"] or (p["confidence"] is not None and not 0 <= p["confidence"] <= 1) for p in places):
        raise ValueError("Invalid POI identity or confidence")
    for record in census:
        values = record["hourly"]
        if values is not None and (len(values) != 24 or any(
            value is not None and (type(value) is not int or not 0 <= value < 2**53) for value in values
        )):
            raise ValueError("Invalid hourly census profile")
    if any(type(lot[key]) is not int or not 0 <= lot[key] < 2**53
           for lot in parking for key in ("capacity", "annualUsage")):
        raise ValueError("Invalid parking totals")


def build_features(input_dir, contract):
    root = Path(input_dir)
    manifest = read_json(root / "manifest.json")
    locations = read_json(root / "locations.json")
    cameras = locations["cameras"]
    places = read_json(root / "places.json")
    roads = read_json(root / "roads.json")
    census = _read_census(root)
    parking = read_json(root / "parking.json")["facilities"]
    release = manifest.pop("overture_release")
    source_versions = compact_json(manifest.pop("source_versions"))
    _validate_inputs(manifest, cameras, places, roads, census, parking, locations["crs"])
    scope = contract.schema["properties"]["municipal_parking_scope_note"]["const"]
    unique_places = list(deduplicate(places))
    result = []
    for camera in sorted(cameras, key=lambda camera: camera["location_id"]):
        origin = pair(camera)
        scales = meters_per_degree(origin[1])

        def in_plane(point):
            return project(point, *origin, scales)

        def nearest_first(points):
            return sorted((math.hypot(*in_plane(pair(p))), p["id"], p) for p in points)

        projected_roads = [(road["roadClass"], [in_plane(point) for point in road["coordinates"]]) for road in roads]
        pois = [(math.hypot(*in_plane(pair(p))), p["group"], discard) for p, discard in unique_places]
        sections = nearest_first(census)
        lots = nearest_first(parking)
        for radius in RADII:
            counts = Counter(group for d, group, discard in pois if d <= radius and not discard)
            inside = [lot for distance_m, _, lot in lots if distance_m <= radius]
            result.append(contract.canonical({
                **manifest, "crs": CRS, "location_id": camera["location_id"], "radius_m": radius,
                "overture_release": release, "source_versions_json": source_versions,
                "coordinate_precision": camera["coordinatePrecision"],
                "poi_total_count": sum(counts.values()),
                "poi_food_drink_count": counts["food_drink"],
                "poi_retail_count": counts["retail"],
                "poi_public_culture_count": counts["public_culture"],
                "poi_deduplicated_count": sum(discard for d, _, discard in pois if d <= radius),
                **_road_metrics(projected_roads, radius),
                **_census_metrics(sections, radius),
                "municipal_parking_count": len(inside),
                "municipal_parking_capacity": sum(lot["capacity"] for lot in inside),
                "municipal_parking_annual_usage": sum(lot["annualUsage"] for lot in inside),
                "municipal_parking_nearest_distance_m": lots[0][0],
                "municipal_parking_scope_note": scope,
            }))
    if len(contract.unique(result)) != len(result):
        raise ValueError("Duplicate urban structure primary key")
    return result


def join_urban_structure_as_of(targets, rows, radius_m):
    targets = list(targets)
    joined = join_static_features_as_of(targets, rows, radius_m)
    return [dict(target, urban_structure=item["mesh_features"])
            for target, item in zip(targets, joined, strict=True)]


def to_dataframe(spark, rows, contract):
    """Create a typed Fabric DataFrame that can be persisted as a Gold table."""
    from pyspark.sql.types import StructType

    spark.conf.set("spark.sql.session.timeZone", "Asia/Tokyo")
    spark.conf.set("spark.sql.parquet.outputTimestampType", "TIMESTAMP_MICROS")
    records = contract.unique(rows)
    if len(records) != len(rows):
        raise ValueError("Duplicate urban structure primary key")
    return spark.createDataFrame([
        tuple(typed_value(row[column["name"]], column["logical_type"]) for column in contract.columns)
        for row in records.values()
    ], StructType.fromJson(contract.spark))


def _spark_roundtrip(spark, rows, contract, destination, existing):
    frame = to_dataframe(spark, rows, contract)
    if frame.schema.jsonValue() != contract.spark:
        raise ValueError("PySpark StructType differs from the TypeScript contract")
    if not existing:
        frame.write.mode("errorifexists").parquet(str(destination))
    restored = spark.read.parquet(str(destination))
    restored = restored.select(*frame.columns)
    if restored.count() != len(rows) or frame.exceptAll(restored).count() or restored.exceptAll(frame).count():
        raise ValueError("Urban structure PySpark Parquet round-trip differs")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--contracts", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--spark", action="store_true", help="Also verify StructType and persist a local PySpark Parquet dataset")
    args = parser.parse_args()
    contract = load_contract(args.contracts)
    rows = build_features(args.input, contract)
    output = args.output.resolve()
    existing = output.exists()
    output.parent.mkdir(parents=True, exist_ok=True)
    encoded = json.dumps(rows, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    json_file = f"{TABLE}.json"
    with TemporaryDirectory(prefix=".urban-structure-", dir=output.parent) as folder:
        temp = Path(folder)
        (temp / json_file).write_text(encoded, encoding="utf-8")
        if args.spark:
            from pyspark.sql import SparkSession

            spark = SparkSession.builder.master("local[2]").appName(TABLE).config(
                "spark.ui.enabled", "false").config("spark.sql.shuffle.partitions", "2").getOrCreate()
            try:
                destination = (output if existing else temp) / f"{TABLE}.parquet"
                _spark_roundtrip(spark, rows, contract, destination, existing)
            finally:
                spark.stop()
        try:
            temp.rename(output)
        except OSError as error:
            if error.errno not in {errno.EEXIST, errno.ENOTEMPTY} or (output / json_file).read_bytes() != encoded.encode():
                raise
    print(compact_json({"rows": len(rows), "duplicate_keys": 0, "spark_parquet_roundtrip": args.spark}))


if __name__ == "__main__":
    main()
