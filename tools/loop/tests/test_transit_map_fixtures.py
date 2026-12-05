"""Verify deterministic anonymous synthetic GTFS and offline 3D building fixtures (Stage 1, offline)."""
import csv
import datetime
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SYNTH_TRANSIT_DIR = ROOT / "data" / "fixtures" / "synthetic" / "transit"
SYNTH_GTFS_DIR = SYNTH_TRANSIT_DIR / "gtfs"
SAMPLES_GTFS_DIR = ROOT / "data" / "samples" / "chitetsu-tram-gtfs"


def read_gtfs_table(name: str):
    with (SYNTH_GTFS_DIR / name).open("r", encoding="utf-8") as fh:
        return list(csv.DictReader(fh))


def active_services_on(target_date: datetime.date):
    """Return active service_ids on target_date, or None when outside feed validity."""
    feed_info = read_gtfs_table("feed_info.txt")[0]
    start = datetime.datetime.strptime(feed_info["feed_start_date"], "%Y%m%d").date()
    end = datetime.datetime.strptime(feed_info["feed_end_date"], "%Y%m%d").date()
    if not (start <= target_date <= end):
        return None  # Never fall back to current schedule for out-of-range dates

    weekday_cols = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
    day_col = weekday_cols[target_date.weekday()]
    ymd = target_date.strftime("%Y%m%d")

    active = set()
    for row in read_gtfs_table("calendar.txt"):
        c_start = datetime.datetime.strptime(row["start_date"], "%Y%m%d").date()
        c_end = datetime.datetime.strptime(row["end_date"], "%Y%m%d").date()
        if c_start <= target_date <= c_end and row[day_col] == "1":
            active.add(row["service_id"])

    for row in read_gtfs_table("calendar_dates.txt"):
        if row["date"] == ymd:
            if row["exception_type"] == "1":
                active.add(row["service_id"])
            elif row["exception_type"] == "2":
                active.discard(row["service_id"])
    return active


def resolve_building_height(props: dict, meta: dict) -> float:
    if props["heightMeters"] is not None:
        return float(props["heightMeters"])
    if props["levels"] is not None:
        return float(props["levels"]) * float(meta["defaultFloorHeightMeters"])
    return float(meta["defaultFallbackHeightMeters"])


def test_synthetic_transit_fixtures_are_separated_and_anonymous():
    assert SYNTH_GTFS_DIR.is_dir()
    assert SYNTH_GTFS_DIR.resolve() != SAMPLES_GTFS_DIR.resolve()

    forbidden_real_names = ("富山地方鉄道", "南富山", "岩瀬浜", "グランドプラザ", "エスタ前", "総曲輪")
    for path in list(SYNTH_GTFS_DIR.glob("*.txt")) + [SYNTH_TRANSIT_DIR / "offline_buildings.geojson"]:
        text = path.read_text(encoding="utf-8")
        for token in forbidden_real_names:
            assert token not in text, f"real transit name {token!r} leaked into {path.name}"


def test_synthetic_gtfs_referential_integrity_and_route_type_quirk():
    agency = read_gtfs_table("agency.txt")
    routes = read_gtfs_table("routes.txt")
    stops = read_gtfs_table("stops.txt")
    trips = read_gtfs_table("trips.txt")
    stop_times = read_gtfs_table("stop_times.txt")
    shapes = read_gtfs_table("shapes.txt")

    assert agency[0]["agency_timezone"] == "Asia/Tokyo"
    # Mirrors real Chitetsu GTFS-JP quirk: tram routes are encoded with route_type=3
    assert all(r["route_type"] == "3" for r in routes)

    route_ids = {r["route_id"] for r in routes}
    stop_ids = {s["stop_id"] for s in stops}
    shape_ids = {sh["shape_id"] for sh in shapes}
    trip_ids = {t["trip_id"] for t in trips}

    assert all(t["route_id"] in route_ids for t in trips)
    assert all(t["shape_id"] in shape_ids for t in trips)
    assert all(st["trip_id"] in trip_ids and st["stop_id"] in stop_ids for st in stop_times)


def test_gtfs_validity_guard_and_holiday_override():
    # Out-of-range past date must NOT reuse current schedule
    assert active_services_on(datetime.date(2025, 5, 1)) is None

    # Normal weekday (2026-05-01 Friday)
    assert active_services_on(datetime.date(2026, 5, 1)) == {"平日"}

    # National holiday on a Monday (2026-05-04) overridden to 土日祝 via calendar_dates
    assert active_services_on(datetime.date(2026, 5, 4)) == {"土日祝"}

    # Scheduled trip count reflects holiday service switch
    trips = read_gtfs_table("trips.txt")
    wk_trips = [t for t in trips if t["service_id"] in active_services_on(datetime.date(2026, 5, 1))]
    hol_trips = [t for t in trips if t["service_id"] in active_services_on(datetime.date(2026, 5, 4))]
    assert len(wk_trips) == 3
    assert len(hol_trips) == 3
    assert {t["trip_id"] for t in wk_trips}.isdisjoint({t["trip_id"] for t in hol_trips})


def test_offline_simple_3d_buildings_geojson_and_height_resolution():
    doc = json.loads((SYNTH_TRANSIT_DIR / "offline_buildings.geojson").read_text(encoding="utf-8"))
    meta = doc["metadata"]
    assert doc["type"] == "FeatureCollection"
    assert meta["dataClassification"] == "synthetic_fixture"
    assert meta["crs"] == "EPSG:4326"

    resolved = {}
    for feat in doc["features"]:
        ring = feat["geometry"]["coordinates"][0]
        assert feat["geometry"]["type"] == "Polygon"
        assert ring[0] == ring[-1], "polygon ring must be closed"
        props = feat["properties"]
        resolved[props["buildingId"]] = (props["heightSource"], resolve_building_height(props, meta))

    assert resolved == {
        "SYN_BLD_01": ("explicit_height", 42.0),
        "SYN_BLD_02": ("estimated_from_levels", 14.0),
        "SYN_BLD_03": ("default_fallback", 9.0),
    }
