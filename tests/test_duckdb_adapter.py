from datetime import date
import json
import shutil

import pytest

from toyama_pulse.adapters.duckdb_local import DuckDBParquetAdapter
from toyama_pulse.adapters.fixture_builder import DEFAULT_SOURCE, build_fixture
from toyama_pulse.adapters.normalization import Feed
from toyama_pulse.adapters.storage import read_json, sha256
from toyama_pulse.contracts.constants import CRS, PEDESTRIAN_NOTE, RIPPLE_NOTE, TIMEZONE, TRANSIT_NOTE
from toyama_pulse.contracts.schemas import PEDESTRIAN_METRICS

DAY = "2026-05-04"
CAM = "SYN_CAM_01"
STOP = "SYN_STOP_01"


@pytest.fixture
def repo(local_snapshot):
    with DuckDBParquetAdapter(local_snapshot) as repository:
        yield repository


def test_manifest_and_deterministic_idempotent_upsert(local_snapshot, tmp_path):
    duplicated = tmp_path / "duplicate-sources"
    shutil.copytree(DEFAULT_SOURCE, duplicated)
    receipts_path = duplicated / "pedestrian/receipts.json"
    source_receipts = read_json(receipts_path)
    receipts_path.write_text(json.dumps(source_receipts + [source_receipts[0]] * 3))
    second = build_fixture(tmp_path / "second", duplicated)
    manifest = read_json(local_snapshot / "manifest.json")
    assert read_json(second) == manifest
    assert build_fixture(second.parent, duplicated) == second
    for table in manifest["tables"].values():
        for file, digest in table["files"].items():
            assert sha256(second.parent / file) == digest
    assert manifest["tables"]["fact_pedestrian_hourly"]["row_count"] == 10 * 24
    assert manifest["generation"]["primary_weather_station_id"] == "SYN_MET_01"


def test_location_envelope_and_provenance(repo):
    all_locations = repo.list_locations()
    assert len(all_locations.items) == 8
    result = repo.list_locations("camera", "SYN_A").to_dict()
    assert set(result) == {"timezone", "crs", "dataClassification", "provenance", "notes", "items"}
    assert (result["timezone"], result["crs"], result["dataClassification"]) == (TIMEZONE, CRS, "synthetic_fixture")
    assert [location["locationId"] for location in result["items"]] == ["SYN_CAM_01", "SYN_CAM_02"]
    source, = result["provenance"]
    assert source["sourceUrl"] == "https://example.invalid/locations"
    assert source["fetchedAtJst"].endswith("+09:00")
    assert len(source["contentSha256"]) == 64
    assert len(repo.get_provenance()) == 9


def test_pedestrian_three_schema_families(repo):
    def metrics(row):
        return {key: getattr(row, key) for key in PEDESTRIAN_METRICS if getattr(row, key) is not None}

    one, two, three = repo.get_pedestrian_counts(date_from=DAY, date_to=DAY, hour_jst=10).items
    assert [len(metrics(row)) for row in (one, two, three)] == [16, 10, 22]
    assert one.dwell_30s_1m_count == 2
    assert all(getattr(two, field) is None for field in PEDESTRIAN_METRICS
               if field.startswith(("age_", "male_", "female_")))
    assert two.passing_count == two.dir_east_count + two.dir_west_count + two.dir_south_count + two.dir_north_count
    assert three.passing_count == (three.dir_south_count + three.dir_north_count
                                   + three.elevator_up_count + three.elevator_down_count
                                   + three.stairs_up_count + three.stairs_down_count)
    assert three.dir_east_count is None and one.dir_south_count is None
    sample = DEFAULT_SOURCE / f"pedestrian/01_{DAY}.csv"
    assert b"\r\n" in sample.read_bytes()
    assert "１分" in sample.read_bytes().decode("cp932")
    assert ",0:00,1:00," in sample.read_bytes().decode("cp932")


def test_pedestrian_zero_missing_outage_and_jst_hours(repo):
    def get(day, camera=CAM, hour=10):
        row, = repo.get_pedestrian_counts(camera, day, day, hour).items
        return row
    assert (get("2026-05-02").passing_count, get("2026-05-02").quality_flag) == (None, "missing_source_file")
    assert (get("2026-05-03").passing_count, get("2026-05-03").quality_flag) == (0, "all_zero_unannotated")
    outage = get("2026-05-05", "SYN_CAM_03")
    assert outage.quality_flag == "device_outage_notice" and outage.passing_count is None
    assert outage.notice_text.startswith("【お知らせ】")
    partial = get("2026-05-01")
    assert partial.quality_flag == "device_outage_notice" and partial.passing_count == 7
    assert partial.male_count is None and partial.age_10_count is None
    result = repo.get_pedestrian_counts(CAM, DAY, DAY)
    assert len(result.items) == 24 and PEDESTRIAN_NOTE in result.notes
    assert [(r.hour_jst, r.passing_count) for r in result.items if not r.is_core_observation_hour] == [
        (0, 2), (1, 0), (2, 0), (3, 0), (4, 3),
    ]
    assert result.items[0].to_dict()["observedAtJst"] == "2026-05-04T00:00:00+09:00"
    assert len(repo.get_pedestrian_counts(CAM, DAY, DAY, core_hours_only=True).items) == 19


def test_gtfs_validity_holiday_and_special_override(repo):
    def schedule(day):
        result = repo.get_transit_stop_hourly(day, STOP)
        assert TRANSIT_NOTE in result.notes
        assert len(result.items) == 24
        return result.items

    normal = schedule("2026-05-11")
    assert normal[10].scheduled_departures == 1 and normal[10].feed_uid == "SYN_REGULAR"
    assert normal[3].scheduled_departures == 0 and normal[3].route_ids == []
    special = schedule("2026-05-01")
    assert special[10].scheduled_departures == 2 and special[10].feed_uid == "SYN_SPECIAL"
    assert special[10].route_ids == ["SYN_R"] and special[10].feed_start_date == date(2026, 5, 1)
    assert schedule("2026-05-02")[0].scheduled_departures == 1  # previous Friday's 24:20 departure
    holiday = schedule(DAY)
    assert holiday[10].scheduled_departures == 0 and holiday[11].scheduled_departures == 2
    assert holiday[11].active_service_ids == ["WE"] and holiday[11].feed_uid == "SYN_SPECIAL"
    for day in ("2025-05-01", "2025-05-02"):
        slot = schedule(day)[10]
        assert slot.scheduled_departures is slot.route_ids is slot.feed_uid is None
        assert slot.validity_status == "out_of_feed_validity"
    catalog = repo.snapshot_metadata["generation"]["transit_feeds"]
    assert all(feed["route_types"] == [3] and feed["agency_names"] == ["Synthetic Operator"] for feed in catalog)
    provenance = next(source for source in repo.get_provenance() if source.source_id == "schedule-regular")
    feed = Feed.read(DEFAULT_SOURCE / "transit/regular", "SYN_REGULAR", vars(provenance))
    assert feed.agencies[0]["agency_name"] == "Synthetic Operator"
    assert b"Synthetic Operator  ," in (DEFAULT_SOURCE / "transit/regular/agency.txt").read_bytes()
    assert repo.get_transit_stop_hourly(DAY, "SYN_STOP_03").items[11].scheduled_departures == 0


def test_weather_semantics_symbols_and_auxiliary_isolation(repo):
    primary = repo.get_weather_hourly()
    weather = {(row.observed_date_jst.isoformat(), row.hour_jst, row.metric_key): row for row in primary.items}
    assert all(row.is_primary_source for row in weather.values())
    instant = weather[(DAY, 10, "air_temperature_c")]
    assert (instant.value, instant.time_semantics) == (20.1, "instant_at_hour_start")
    rain = weather[(DAY, 10, "precipitation_mm")]
    assert (rain.value, rain.raw_value, rain.phenomenon_absent, rain.time_semantics) == (
        0.0, "0.0", None, "accumulated_hour_slot",
    )
    dry = weather[(DAY, 11, "precipitation_mm")]
    assert (dry.value, dry.raw_value, dry.phenomenon_absent, dry.quality_flag, dry.homogeneity_number) == (
        0.0, "--", True, "no_phenomenon", 2,
    )
    assert weather[("2026-05-03", 23, "precipitation_mm")].value == 1.2
    assert weather[(DAY, 0, "air_temperature_c")].value == 15.0
    assert weather[(DAY, 0, "precipitation_mm")].value == 0.3
    by_raw = {row.raw_value: row for row in weather.values()}
    for raw, quality in [("×", "missing"), ("///", "unavailable"), ("#", "suspect"), ("", "unavailable"),
                         ("23.5 #", "suspect")]:
        assert by_raw[raw].value is None and by_raw[raw].quality_flag == quality
    assert (by_raw["15.1)"].value, by_raw["15.1)"].quality_flag) == (15.1, "quasi_normal")
    assert (by_raw["1.1]"].value, by_raw["1.1]"].quality_flag) == (1.1, "insufficient")
    aux = repo.get_weather_hourly(DAY, DAY, "SYN_MET_AUX", include_auxiliary=True).items
    assert len(aux) == 6 and all(row.quality_flag == "unverified_auxiliary" for row in aux)
    snow, = [row for row in aux if row.hour_jst == 10 and row.metric_key == "snow_depth_cm"]
    assert snow.value == 0.0 and weather[(DAY, 10, "snow_depth_cm")].value is None
    auxiliary_raw = (DEFAULT_SOURCE / "weather/auxiliary.csv").read_bytes()
    assert auxiliary_raw.decode("cp932").split("\r\n")[0] == "0,晴,15.2,0.0"
    assert {(row.metric_key, row.raw_value) for row in aux if row.hour_jst == 10} == {
        ("air_temperature_c", "21.6"), ("weather_label", "晴"), ("snow_depth_cm", "0.0"),
    }
    assert not repo.get_weather_hourly(DAY, DAY, "SYN_MET_AUX").items
    gold = next(row for row in repo.read_table("gold_pedestrian_hourly_with_weather")
                if row["location_id"] == CAM and row["observed_date_jst"].isoformat() == DAY and row["hour_jst"] == 10)
    assert (gold["air_temperature_c"], gold["precipitation_mm"], gold["sunshine_hours"]) == (20.1, 0.0, 0.4)
    assert gold["is_national_holiday"] and gold["day_of_week_iso"] == 1


def test_events_keep_all_four_precisions_and_per_day_sessions(repo):
    exact, multi, start_only, date_only = repo.list_events().items
    assert [event.time_precision for event in (exact, multi, start_only, date_only)] == [
        "exact_datetime", "multi_day_per_day_hours", "start_time_only", "date_only",
    ]
    assert [session.start_time_jst for session in multi.sessions] == ["10:30:00", "09:00:00"]
    assert [session.end_time_jst for session in multi.sessions] == ["13:30:00", "11:00:00"]
    assert start_only.sessions[0].end_time_jst is None
    assert date_only.sessions[0].start_time_jst is date_only.sessions[0].end_time_jst is None
    filtered, = repo.list_events("2026-05-03", "2026-05-03").to_dict()["items"]
    assert filtered["eventId"] == multi.event_id
    assert [session["dateJst"] for session in filtered["sessions"]] == ["2026-05-03"]


def test_gold_profile_distance_and_ripple(repo):
    profile = repo.get_pedestrian_hourly_profile(CAM).items
    weekday = next(row for row in profile if (row.calendar_day_type, row.day_of_week_iso, row.hour_jst) ==
                   ("weekday", 1, 10))
    assert (weekday.valid_sample_count, weekday.missing_sample_count, weekday.zero_sample_count) == (2, 1, 0)
    assert (weekday.total_passing_count, weekday.average_passing_count) == (40, 20.0)
    zero = next(row for row in profile if (row.calendar_day_type, row.day_of_week_iso, row.hour_jst) ==
                ("weekend_holiday", 7, 10))
    assert (zero.valid_sample_count, zero.missing_sample_count, zero.zero_sample_count) == (1, 0, 1)
    null = next(row for row in profile if (row.calendar_day_type, row.day_of_week_iso, row.hour_jst) ==
                ("weekend_holiday", 6, 10))
    assert null.average_passing_count is null.total_passing_count is None
    assert null.valid_sample_count == 0 and null.missing_sample_count == 1
    nearest, = repo.get_location_tram_access(CAM, 150).items
    assert nearest.stop_location_id == STOP and nearest.distance_rank == 1
    assert nearest.distance_meters == pytest.approx(111.19508, rel=1e-6)
    assert nearest.estimated_walk_minutes == pytest.approx(nearest.distance_meters / 80)
    result = repo.get_ripple_comparison("SYN_EVT_01")
    normal, zero, missing, unmatched = result.items
    assert (normal.delta_count, normal.delta_rate, normal.weather_matched) == (5, 0.5, True)
    assert zero.delta_count == 20 and zero.delta_rate is None
    assert missing.delta_count is missing.delta_rate is None and not missing.valid_hour_slot
    assert unmatched.delta_rate == 0.0 and unmatched.weather_matched is False
    assert RIPPLE_NOTE in result.notes and all(row.causal_disclaimer == RIPPLE_NOTE for row in result.items)
    assert [row.hour_jst for row in repo.get_ripple_comparison("SYN_EVT_01", True).items] == [10, 11]
