"""Snapshot metadata and the three app GeoJSON layers."""
from collections import defaultdict
from pathlib import Path

from .gold import sample_stats
from .ingest import digest, json_bytes, write_bytes

GEOJSON_FILES = ("locations.geojson", "location_tram_access.geojson", "pedestrian_summary.geojson")


def snapshot_metadata(contracts, rows, generation):
    classes = {row["data_classification"] for name, table in rows.items() if name != "bronze_receipt"
               for row in table if "data_classification" in row}
    classifications = sorted(classes)
    return dict(schema_version=contracts.schema_version, timezone=contracts.timezone, crs=contracts.crs,
                data_classification=classifications[0] if len(classifications) == 1 else classifications,
                notes=contracts.notes, generation=generation)


def point(row):
    return [row["longitude"], row["latitude"]]


def feature(kind, coordinates, properties):
    return dict(type="Feature", geometry=dict(type=kind, coordinates=coordinates), properties=properties)


def geojson_bundle(rows, metadata):
    locations = {row["location_id"]: row for row in rows["dim_location"]}
    passages = defaultdict(list)
    for row in rows["fact_pedestrian_hourly"]:
        passages[row["location_id"]].append(row)
    indexed = sorted(locations.values(), key=lambda row: row["location_id"])
    location_features = [feature("Point", point(row), row) for row in indexed]
    tram_features = [
        feature("LineString", [point(locations[row["camera_location_id"]]), point(locations[row["stop_location_id"]])], row)
        for row in sorted(rows["gold_location_tram_access"], key=lambda row: (row["camera_location_id"], row["distance_rank"]))
    ]
    summaries = []
    for location in indexed:
        if location["location_type"] != "camera":
            continue
        camera = location["location_id"]
        counts = passages[camera]
        dates = [row["observed_date_jst"] for row in counts if row["passing_count"] is not None]
        classes = {row["data_classification"] for row in counts}
        if len(classes) > 1:
            raise ValueError(f"Cannot summarize mixed pedestrian data classifications for {camera}")
        summaries.append(feature("Point", point(location), dict(
            **{key: location[key] for key in ("location_id", "display_name", "coordinate_precision")},
            **sample_stats([row["passing_count"] for row in counts]),
            latest_observed_date_jst=max(dates, default=None),
            data_classification=next(iter(classes), location["data_classification"]),
        )))
    bundle_metadata = {key: metadata[key] for key in ("schema_version", "timezone", "crs", "data_classification", "notes")}
    bundle_metadata["provenance"] = rows["dim_dataset_provenance"]
    return {
        name: dict(type="FeatureCollection", metadata=bundle_metadata, features=features)
        for name, features in zip(GEOJSON_FILES, (location_features, tram_features, summaries), strict=True)
    }


def export_geojson(output, rows, metadata):
    result = {}
    for name, collection in geojson_bundle(rows, metadata).items():
        path = f"geojson/{name}"
        content = json_bytes(collection)
        write_bytes(Path(output) / path, content)
        result[path] = dict(sha256=digest(content), feature_count=len(collection["features"]))
    return result
