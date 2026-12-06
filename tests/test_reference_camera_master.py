from datetime import datetime, timedelta
import json
from math import asin, cos, radians, sin, sqrt
from pathlib import Path
from urllib.parse import urlparse

import pytest

from toyama_pulse.contracts.enums import CoordinatePrecision

MASTER = Path(__file__).resolve().parents[1] / "data/reference/toyama_ai_camera_locations.json"


def distance(first, second):
    lon1, lat1 = map(radians, first)
    lon2, lat2 = map(radians, second)
    half_chord = sin((lat2 - lat1) / 2) ** 2 + cos(lat1) * cos(lat2) * sin((lon2 - lon1) / 2) ** 2
    return 2 * 6371008.8 * asin(sqrt(half_chord))


def test_reference_master_has_27_auditable_cameras_and_52_devices():
    data = json.loads(MASTER.read_text())
    cameras = data["cameras"]
    assert [row["location_id"] for row in cameras] == [f"{index:02}" for index in range(1, 28)]
    assert data["crs"] == "EPSG:4326" and sum(row["camera_count"] for row in cameras) == 52
    assert len({(row["longitude"], row["latitude"]) for row in cameras}) == 27
    assert sum(row["db_name"] != row["cam_js_name"] for row in cameras) == 6
    for row in cameras:
        zone = "north" if row["area_id"] == "1" else "south"
        fit = data["calibration"][zone]
        assert fit["controlResidualMaxMeters"] < 10
        assert row["crs"] == "EPSG:4326" and row["data_classification"] == "estimated"
        assert 137.209 < row["longitude"] < 137.221 and 36.687 < row["latitude"] < 36.708
        assert row["coordinatePrecision"] in set(CoordinatePrecision) - {CoordinatePrecision.SYNTHETIC_REFERENCE}
        assert urlparse(row["coordinateSourceUrl"]).scheme == "https"
        assert datetime.fromisoformat(row["coordinateSourceFetchedAt"]).utcoffset() == timedelta(hours=9)
        assert row["coordinateBasisNote"]
        assert set(row["supportingSourceIds"]) <= data["sources"].keys()
        assert {"cam.js", "official.webp"} <= set(row["supportingSourceIds"])
        assert 250 <= row["dp_x"] <= 650 and 350 <= row["dp_y"] <= 1500
        assert all(type(row[key]) is int for key in ("dp_x", "dp_y"))
        units = [row["dp_x"] * data["mapPixelsPerDrawingUnit"], row["dp_y"] * data["mapPixelsPerDrawingUnit"], 1]
        derived = [sum(value * coefficient[index] for value, coefficient in zip(units, fit["affineCoefficients"]))
                   for index in (0, 1)]
        assert derived == pytest.approx([row["longitude"], row["latitude"]], abs=5.1e-7, rel=0)
    assert {row["location_id"] for row in cameras if not row["supports_attributes"]} == {"06", "07"}
    assert cameras[6]["schema_variant"] == "station_4way_10"
    assert cameras[7]["schema_variant"] == "underpass_6part_22"
    assert cameras[6]["direction_breakdown_type"] == "cardinal_4way"
    assert cameras[7]["direction_breakdown_type"] == "underpass_6part"


def test_reference_master_relative_geography_and_ground_distances():
    data = json.loads(MASTER.read_text())
    cameras = data["cameras"]
    north, south = cameras[:13], cameras[13:]
    assert {row["area_id"] for row in north} == {"1"}
    assert {row["area_id"] for row in south} == {"2"}
    assert min(row["latitude"] for row in north) - max(row["latitude"] for row in south) > 0.009
    assert cameras[6]["latitude"] > cameras[5]["latitude"]  # concourse north of the southern interior
    street = sorted(cameras[13:22], key=lambda row: row["dp_x"])
    assert [row["longitude"] for row in street] == sorted(row["longitude"] for row in street)
    expected_ranges = {
        ("07", "GTFS stop 3001-C15_01"): (15, 90),
        ("07", "EVT_20250323_WEEKEND"): (30, 130),
        ("17", "GTFS stop 3002-C25_01"): (45, 150),
        ("17", "EVT_20260613_SKILL_SHOW"): (100, 225),
        ("17", "OSM way 220014128"): (40, 120),
        ("14", "GTFS stop 3002-C24_01"): (45, 150),
        ("14", "EVT_20260926_TOYAMA_FESTIVAL"): (120, 270),
        ("14", "gsi-7.json"): (0, 60),
    }
    seen = set()
    for point in data["validationReferences"]:
        uid, source = point["cameraId"], point["source"]
        low, high = expected_ranges[uid, source]
        camera = cameras[int(uid) - 1]
        actual = distance((camera["longitude"], camera["latitude"]), (point["longitude"], point["latitude"]))
        assert low < actual < high
        assert actual == pytest.approx(point["distanceMeters"], abs=0.051)
        seen.add((uid, source))
    assert seen == expected_ranges.keys()
