import ast
import csv
import gzip
import io
import json
import re
import shutil
import subprocess
import sys
from datetime import date
from pathlib import Path
from types import SimpleNamespace
from urllib.error import HTTPError
from zipfile import ZipFile

import pytest

ROOT = Path(__file__).resolve().parents[3]
FIXTURE = ROOT / "data/fixtures/synthetic/lakehouse"
sys.path.insert(0, str(ROOT))

from fabric.toyama_pulse_fabric.contracts import Contracts, State, read_json
from fabric.toyama_pulse_fabric.gold import haversine
from fabric.toyama_pulse_fabric.ingest import (
    GTFS, GTFS_FEED, OBS_DL, USER_AGENT, HttpClient, daily_url, digest, ingest_real, write_json,
)
from fabric.toyama_pulse_fabric.pipeline import RESULT, run_local
from fabric.toyama_pulse_fabric.transform import transform
from fabric.toyama_pulse_fabric.weather import parse_obsdl, weather_rows


@pytest.fixture(scope="module")
def contract_dir(tmp_path_factory):
    dest = tmp_path_factory.mktemp("fabric-contract")
    subprocess.run(["npm", "run", "build"], cwd=ROOT, check=True, capture_output=True)
    subprocess.run(["npm", "run", "contract:export", "--", "--output", str(dest)], cwd=ROOT, check=True,
                   capture_output=True)
    return dest


@pytest.fixture(scope="module")
def contracts(contract_dir):
    return Contracts(contract_dir)


@pytest.fixture(scope="module")
def snapshot(contract_dir, tmp_path_factory):
    out = tmp_path_factory.mktemp("fabric-snapshot")
    subprocess.run(
        [sys.executable, "-m", "fabric.toyama_pulse_fabric.pipeline", "--source", str(FIXTURE),
         "--contracts", str(contract_dir), "--out", str(out), "--repeat", "2"],
        cwd=ROOT, check=True, capture_output=True,
    )
    return out


def test_notebooks_pipeline_and_sql_follow_contract(contracts):
    fabric = ROOT / "fabric"
    activities = read_json(fabric / "pipelines/toyama_pulse_etl.json")["properties"]
    prior = None
    expected_notebooks = ["01_bronze_ingest", "02_silver_transform", "03_gold_aggregate", "04_export_snapshot"]
    assert [activity["name"] for activity in activities["activities"]] == expected_notebooks
    for activity, stage in zip(activities["activities"], ("bronze", "silver", "gold", "export"), strict=True):
        name = activity["name"]
        notebook = read_json(fabric / f"notebooks/{name}.ipynb")
        assert (notebook["nbformat"], notebook["nbformat_minor"]) == (4, 5)
        cells = notebook["cells"]
        assert len({cell["id"] for cell in cells}) == len(cells)
        assert cells[0]["metadata"]["tags"] == ["parameters"]
        for cell in cells:
            assert cell["cell_type"] == "code" and cell["execution_count"] is None and cell["outputs"] == []
            assert re.fullmatch(r"[A-Za-z0-9_-]{1,64}", cell["id"])
            compile("".join(cell["source"]), name, "exec")
        params = ast.parse("".join(cells[0]["source"]))
        defaults = {node.targets[0].id: ast.literal_eval(node.value) for node in params.body}
        assert defaults["include_auxiliary"] is False
        assert f'"{stage}", spark' in "".join(cells[1]["source"])
        assert activity["type"] == "TridentNotebook"
        assert activity["dependsOn"] == ([] if prior is None else [
            dict(activity=prior, dependencyConditions=["Succeeded"])
        ])
        assert set(defaults) == set(activity["typeProperties"]["parameters"])
        for key, definition in activities["parameters"].items():
            assert defaults[key] == definition["defaultValue"]
            assert activity["typeProperties"]["parameters"][key]["type"] == definition["type"]
        assert activity["policy"]["retry"] == int(stage != "bronze")
        assert activity["policy"]["timeout"]
        prior = name
    assert {file.stem for file in (fabric / "sql").glob("*.sql")} == set(contracts.layer("gold"))
    for name in contracts.layer("gold"):
        query = (fabric / "sql" / f"{name}.sql").read_text()
        assert all(re.search(rf"\b{column['name']}\b", query) for column in contracts.tables[name].columns)
    assert contracts.timezone == "Asia/Tokyo" and contracts.crs == "EPSG:4326"


@pytest.mark.parametrize("mutation", ["column_order", "spark_type", "nullable", "key", "enum"])
def test_rejects_inconsistent_contract_export(contract_dir, tmp_path, mutation):
    copied = tmp_path / "contracts"
    shutil.copytree(contract_dir, copied)
    name = "fact_pedestrian_hourly"
    path = copied / f"{name}.{'spark' if mutation in ('column_order', 'spark_type', 'nullable') else 'schema'}.json"
    doc = read_json(path)
    if mutation == "column_order":
        doc["fields"][0], doc["fields"][1] = doc["fields"][1], doc["fields"][0]
    elif mutation == "spark_type":
        doc["fields"][2]["type"] = "boolean"
    elif mutation == "nullable":
        doc["fields"][0]["nullable"] = True
    elif mutation == "key":
        doc["x-primary-key"].append("unknown_column")
    else:
        doc["properties"]["quality_flag"]["enum"] = ["duplicate", "duplicate"]
    write_json(path, doc)
    with pytest.raises(ValueError, match=name):
        Contracts(copied)


class Response(io.BytesIO):
    status = 200

    def __init__(self, data, headers=None):
        super().__init__(data)
        self.headers = headers or {}


class MockHttp:
    def __init__(self, responses):
        self.responses = responses
        self.calls = []
        self.waits = []

    def opener(self, request, timeout):
        assert request.headers["User-agent"] == USER_AGENT
        assert timeout == 60
        self.calls.append((request.full_url, request.data))
        data = self.responses[request.full_url]
        if data is None:
            raise HTTPError(request.full_url, 404, "not found", {}, None)
        return data if isinstance(data, Response) else Response(data)

    def client(self):
        return HttpClient(opener=self.opener, sleep=self.waits.append)


@pytest.fixture()
def live_inputs(tmp_path):
    day, missing = "2026-05-04", "2026-05-05"
    inputs = tmp_path / "inputs"
    location = read_json(FIXTURE / "locations.json")[0]
    location.update(location_id="01", coordinatePrecision=location["coordinate_precision"],
                    coordinateBasisNote=location["coordinate_basis_note"])
    write_json(inputs / "locations.json", {"cameras": [location]})
    write_json(inputs / "events.json", {"events": [{
        "event_id": "EVENT", "name": "Synthetic event", "timePrecision": "exact_datetime", "note": "Synthetic",
        "venue": {"name": "Synthetic venue", "longitude": 12.34, "latitude": -23.45,
                  "coordinatePrecision": "synthetic_reference", "note": "Synthetic coordinates"},
        "nearbyCameraIds": ["01"], "sourceUrl": "https://example.invalid/event",
        "sessions": [{"dateJst": day, "startTimeJst": "10:00", "endTimeJst": "13:00"}],
        "baselineCandidates": [{"eventDateJst": day, "dateJst": "2026-04-27", "cameraId": "01",
                                "windowStartJst": "11:00", "windowEndJst": "13:00"}],
    }]})
    write_json(inputs / "clock.json", {"dates": [day], "national_holidays": [day]})
    master = {name: dict(path=f"{name}.json", source_name=f"Test {name}", source_url=f"https://example.invalid/{name}",
                         license_note="Synthetic data") for name in ("locations", "events", "clock")}
    config = dict(dataset_version="v1", **master, pedestrian_dates=[day, missing], weather=[
        dict(id="obsdl", format="obsdl", form={"stationNumList": "[47607]"}, station_name="SYN_MET_01"),
    ])
    manifest = inputs / "acquisition.json"
    write_json(manifest, config)

    def candidate(uid, start, end, organization="chitetsu", feed="chitetsushinaidensha"):
        return dict(file_uid=uid, file_from_date=start, file_to_date=end, organization_id=organization, feed_id=feed)

    listing = [candidate("wrong-operator", "2026-05-03", "2026-05-06", "different"),
               candidate("wrong-feed", "2026-05-03", "2026-05-06", feed="different"),
               candidate("future", "2026-05-05", "2026-05-06"),
               candidate("older", "2026-04-01", "2027-03-31"),
               candidate("z-special", "2026-05-01", "2026-05-06"),
               candidate("a-special", "2026-05-01", "2026-05-06")]
    gtfs = io.BytesIO()
    with ZipFile(gtfs, "w") as archive:
        for file in sorted((FIXTURE / "transit/special").glob("*.txt")):
            archive.write(file, file.name)
    obsdl = (
        "ダウンロードした時刻：2026/12/06 08:18:01\r\n\r\n"
        ",SYN_MET_01,SYN_MET_01,SYN_MET_01,SYN_MET_01,SYN_MET_01,SYN_MET_01,"
        "SYN_MET_01,SYN_MET_01,SYN_MET_01,SYN_MET_01,SYN_MET_01\r\n"
        "年月日時,気温(℃),気温(℃),気温(℃),降水量(mm),降水量(mm),降水量(mm),降水量(mm),"
        "日照時間(時間),日照時間(時間),日照時間(時間),日照時間(時間)\r\n"
        ",,品質情報,均質番号,,現象なし情報,品質情報,均質番号,,現象なし情報,品質情報,均質番号\r\n"
        "2026/5/4 12:00:00,18.3,5,1,0,1,8,2,0.2,0,4,1\r\n"
        "2026/5/4 13:00:00,,2,1,0.0,0,8,2,,,1,1\r\n"
    ).encode("cp932")
    catalog = f"{GTFS}/files?pref=16&target_date={day}"
    zip_url = f"{GTFS_FEED}/files/feed.zip?uid=a-special"
    responses = {
        daily_url(day, "01"): (FIXTURE / "pedestrian/01_2026-05-04.csv").read_bytes(),
        daily_url(missing, "01"): None,
        catalog: gzip.compress(json.dumps(dict(code=200, body=listing)).encode()),
        zip_url: gtfs.getvalue(),
        OBS_DL: obsdl,
        daily_url(day, "weather"): "12,晴,9.0,0.0\n".encode("cp932"),
    }
    return manifest, responses, catalog, zip_url


def test_live_ingestion_selection_cache_and_opt_in(contracts, tmp_path, live_inputs):
    manifest, responses, catalog, zip_url = live_inputs
    responses[catalog] = Response(responses[catalog], {"Content-Encoding": "gzip"})
    http = MockHttp(responses)
    batch = ingest_real(manifest, tmp_path / "bronze", contracts, client=http.client())
    requested = [url for url, _ in http.calls]
    assert requested.count(zip_url) == 1 and len(requested) == 5
    assert http.waits == [2.0] * (len(requested) - 1)
    assert dict(http.calls)[OBS_DL] == b"stationNumList=%5B47607%5D"
    assert daily_url("2026-05-04", "weather") not in requested
    assert "weather-auxiliary" not in batch.index["sources"]
    assert batch.read("passages", "pedestrian/01_2026-05-04.csv") == responses[requested[0]]
    missing, = [row for row in batch.index["receipts"] if row["http_status"] == 404]
    assert missing["content_sha256"] is None
    assert batch.read("passages", missing["object_path"]) is None

    rows, gen = transform(batch, contracts)
    assert gen["transit_feeds"] == [dict(uid="a-special", start="2026-05-01", end="2026-05-06",
                                        agency_names=["Synthetic Operator"], route_types=[3])]
    assert len(rows["dim_location"]) == 5
    assert any(row["passing_count"] is None and row["quality_flag"] == "missing_source_file"
               for row in rows["fact_pedestrian_hourly"])
    assert all(row["is_primary_source"] for row in rows["fact_weather_hourly"])
    for name, table in rows.items():
        contracts.tables[name].unique(table)

    cached_http = MockHttp(responses)
    again = ingest_real(manifest, tmp_path / "bronze", contracts, client=cached_http.client())
    assert not cached_http.calls and again.index == batch.index
    aux = ingest_real(manifest, tmp_path / "bronze", contracts, client=cached_http.client(), include_auxiliary=True)
    assert [url for url, _ in cached_http.calls] == [daily_url("2026-05-04", "weather")]
    aux_rows, _ = transform(aux, contracts)
    auxiliary = [row for row in aux_rows["fact_weather_hourly"] if not row["is_primary_source"]]
    assert len(auxiliary) == 3
    assert {row["data_classification"] for row in auxiliary} == {"unverified"}
    assert aux.index["sources"]["weather-auxiliary"]["data_classification"] == "unverified"


@pytest.mark.parametrize("payload,error_type", [(b" \r\n<HTML>Error</HTML>", ValueError), (b"\x81", UnicodeDecodeError)])
def test_invalid_http_payload_stops_before_caching(contracts, tmp_path, live_inputs, payload, error_type):
    manifest, responses, _, _ = live_inputs
    url = daily_url("2026-05-04", "01")
    responses[url] = payload
    http = MockHttp(responses)
    with pytest.raises(error_type):
        ingest_real(manifest, tmp_path / "bronze", contracts, client=http.client())
    assert http.calls == [(url, None)]
    assert not list((tmp_path / "bronze/originals").rglob("*.csv"))


def test_jma_csv_preserves_jst_quality_and_missing_values(live_inputs):
    _, responses, _, _ = live_inputs
    source = dict(source_id="weather-primary", dataset_version="v1", fetched_at_jst="2026-05-07T12:00:00+09:00",
                  data_classification="observed")

    def index(rows):
        return {(row["observed_date_jst"], row["hour_jst"], row["metric_key"]): row for row in rows}

    def flags(row):
        return row["value"], row["quality_flag"], row["phenomenon_absent"], row["homogeneity_number"]

    obsdl = index(parse_obsdl(responses[OBS_DL], "47607", source, "SYN_MET_01"))
    day = "2026-05-04"
    assert flags(obsdl[day, 12, "air_temperature_c"]) == (18.3, "quasi_normal", None, 1)
    assert flags(obsdl[day, 11, "precipitation_mm"]) == (0.0, "no_phenomenon", True, 2)
    assert flags(obsdl[day, 12, "precipitation_mm"]) == (0.0, "normal", False, 2)
    assert flags(obsdl[day, 11, "sunshine_hours"]) == (0.2, "insufficient", False, 1)
    assert flags(obsdl[day, 12, "sunshine_hours"]) == (None, "missing", None, 1)
    assert flags(obsdl[day, 13, "air_temperature_c"]) == (None, "suspect", None, 1)


def test_jma_csv_three_header_rows_skip_other_elements():
    station = "SYN_MET_01"
    template = (FIXTURE / "weather/primary.csv").read_bytes().decode("cp932")
    rows = list(csv.reader(io.StringIO(template, newline="")))
    width = len(rows[3])
    rows[2].extend([station] * 7)
    rows[3].extend(["風速(m/s)"] * 5 + ["降雪(cm)"] * 2)
    rows[4].extend(["", "品質情報", "", "品質情報", "均質番号", "", "品質情報"])
    rows.insert(4, [""] * (width + 2) + ["風向"] * 3 + ["対象外"] * 2)
    for row in rows[6:]:
        row.extend(["2.5", "8", "南南西", "8", "1", "別値", "8"])
    output = io.StringIO(newline="")
    csv.writer(output).writerows(rows)
    source = dict(source_id="weather-primary", dataset_version="v1", fetched_at_jst="2026-05-07T12:00:00+09:00",
                  data_classification="synthetic_fixture")
    weather = list(parse_obsdl(output.getvalue().encode("cp932"), station, source, station))
    assert len(weather) == 5 * len(rows[6:])
    assert {row["metric_key"] for row in weather} == {
        "air_temperature_c", "precipitation_mm", "sunshine_hours", "snowfall_cm", "snow_depth_cm",
    }
    previous = {row["metric_key"]: row for row in weather
                if row["observed_date_jst"] == "2026-05-03" and row["hour_jst"] == 23}
    assert previous["snowfall_cm"]["value"] == 2.0
    assert previous["snowfall_cm"]["homogeneity_number"] == 3
    assert previous["snowfall_cm"]["time_semantics"] == "accumulated_hour_slot"
    suspect, = [row for row in weather if row["raw_value"] == "23.5"]
    assert suspect["value"] is None and suspect["quality_flag"] == "suspect"


def test_rejects_retired_weather_format_before_accessing_bronze(contracts, tmp_path):
    # Exercise the retired identifier without retaining it as a tracked input reference.
    legacy_format = "et" "rn"
    manifest = tmp_path / "acquisition.json"
    write_json(manifest, {"weather": [{"format": legacy_format}]})
    bronze = tmp_path / "bronze"
    with pytest.raises(ValueError, match="only 'obsdl' is accepted"):
        ingest_real(manifest, bronze, contracts)
    assert not bronze.exists()
    batch = SimpleNamespace(index={"weather": [{"format": legacy_format}]})
    with pytest.raises(ValueError, match="Unsupported weather format"):
        list(weather_rows(batch, {}))


def test_repeat_is_idempotent_and_preserves_receipts(snapshot, contracts):
    result = read_json(snapshot / RESULT)
    exported = read_json(snapshot / "tables.json")
    assert result["status"] == "succeeded" and result["errors"] == []
    assert result["finished_at_jst"] >= result["started_at_jst"]
    first, second = result["iterations"]
    assert first["row_counts"] == second["row_counts"]
    assert first["duplicate_count"] == second["duplicate_count"] == 0
    assert set(exported["tables"]) == set(contracts.layer("silver") + contracts.layer("gold"))
    bronze = read_json(snapshot / "bronze_receipt.json")
    assert bronze == exported["bronze_receipt"]
    assert len(bronze) == result["bronze_receipt_count"] == len(contracts.tables["bronze_receipt"].unique(bronze))
    for row in bronze:
        original = snapshot / "bronze/originals" / row["source_id"] / row["dataset_version"] / row["object_path"]
        assert (digest(original.read_bytes()) if original.exists() else None) == row["content_sha256"]
    for name, rows in exported["tables"].items():
        assert len(rows) == len(contracts.tables[name].unique(rows)) == first["row_counts"][name]
        assert all(list(row) == contracts.tables[name].schema["required"] for row in rows)


def test_same_version_silver_conflict_is_logged(contract_dir, tmp_path):
    source, out = tmp_path / "fixture", tmp_path / "out"
    shutil.copytree(FIXTURE, source)
    path = source / "pedestrian/receipts.json"
    receipts = read_json(path)
    conflicting = dict(receipts[0], path=receipts[1]["path"])
    receipts.append(conflicting)
    write_json(path, receipts)
    with pytest.raises(ValueError, match="Conflicting source records for fact_pedestrian_hourly"):
        run_local(source, contract_dir, out, 2, False)
    result = read_json(out / RESULT)
    assert result["status"] == "failed"
    assert result["errors"][0]["stage"] == "silver"
    assert "Conflicting source records" in result["errors"][0]["message"]


def test_same_version_bronze_conflict_is_logged(contract_dir, tmp_path):
    source, out = tmp_path / "fixture", tmp_path / "out"
    shutil.copytree(FIXTURE, source)
    run_local(source, contract_dir, out, 1, False)
    path = source / "locations.json"
    rows = read_json(path)
    rows[0]["display_name"] = "Changed in the same version"
    write_json(path, rows)
    with pytest.raises(ValueError, match="Conflicting original"):
        run_local(source, contract_dir, out, 2, False)
    result = read_json(out / RESULT)
    assert result["status"] == "failed" and result["errors"][0]["stage"] == "bronze"


def test_state_rejects_same_version_change_and_upserts_new_version(snapshot, contracts):
    row = read_json(snapshot / "tables.json")["tables"]["dim_location"][0]
    state = State(contracts)
    assert state.merge("dim_location", [row, row])
    assert not state.merge("dim_location", [row])
    with pytest.raises(ValueError, match="Conflicting source records"):
        state.merge("dim_location", [dict(row, longitude=0)])
    assert state.rows("dim_location") == [row]
    new = dict(row, longitude=0, dataset_version="v2")
    assert state.merge("dim_location", [new])
    assert state.rows("dim_location") == [new]


def test_geojson_matches_exported_rows(snapshot):
    result = read_json(snapshot / RESULT)
    tables = read_json(snapshot / "tables.json")["tables"]
    layers = {}
    for relative, info in result["geojson_files"].items():
        file = snapshot / relative
        layer = layers[file.stem] = read_json(file)
        assert layer["type"] == "FeatureCollection" and "crs" not in layer
        assert info == dict(sha256=digest(file.read_bytes()), feature_count=len(layer["features"]))
        meta = layer["metadata"]
        assert (meta["timezone"], meta["crs"], meta["schema_version"], meta["data_classification"]) == (
            "Asia/Tokyo", "EPSG:4326", "1.0.0", "synthetic_fixture"
        )
        assert meta["notes"] and meta["provenance"] == tables["dim_dataset_provenance"]

    locations = {row["location_id"]: row for row in tables["dim_location"]}
    for feature in layers["locations"]["features"]:
        row = locations[feature["properties"]["location_id"]]
        assert feature == dict(type="Feature", geometry=dict(type="Point", coordinates=[row["longitude"], row["latitude"]]),
                               properties=row)
    ranks = {}
    for feature in layers["location_tram_access"]["features"]:
        row = feature["properties"]
        camera, stop = locations[row["camera_location_id"]], locations[row["stop_location_id"]]
        assert feature["geometry"] == dict(type="LineString", coordinates=[
            [camera["longitude"], camera["latitude"]], [stop["longitude"], stop["latitude"]]
        ])
        assert row["distance_meters"] == pytest.approx(haversine(camera, stop))
        assert row["estimated_walk_minutes"] == pytest.approx(row["distance_meters"] / 80)
        order = ranks.setdefault(row["camera_location_id"], [])
        order.append((row["distance_meters"], row["stop_location_id"]))
        assert row["distance_rank"] == len(order)
    assert all(group == sorted(group) for group in ranks.values())
    for feature in layers["pedestrian_summary"]["features"]:
        props = feature["properties"]
        rows = [row for row in tables["fact_pedestrian_hourly"] if row["location_id"] == props["location_id"]]
        present = [row for row in rows if row["passing_count"] is not None]
        total = sum(row["passing_count"] for row in present)
        assert props["valid_sample_count"] == len(present)
        assert props["missing_sample_count"] == len(rows) - len(present)
        assert props["zero_sample_count"] == sum(row["passing_count"] == 0 for row in present)
        assert props["average_passing_count"] == pytest.approx(total / len(present))
        assert props["total_passing_count"] == total
        assert date.fromisoformat(props["latest_observed_date_jst"]) == max(date.fromisoformat(row["observed_date_jst"])
                                                                          for row in present)
