import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
FIXTURE = ROOT / "data/fixtures/synthetic/urban-structure"
sys.path.insert(0, str(ROOT))

from fabric.toyama_pulse_fabric.urban_structure import (
    TABLE, build_features, clip_segment_length, join_urban_structure_as_of, load_contract,
)


def run(*args):
    return subprocess.run(args, cwd=ROOT, check=True, capture_output=True, text=True)


@pytest.fixture(scope="module")
def output(tmp_path_factory):
    work = tmp_path_factory.mktemp("urban-structure")
    schema, gold, python = (work / name for name in ("contracts", "gold", "python"))
    run("npm", "run", "build")
    run("npm", "run", "urban-structure:contracts", "--", "--output", str(schema))
    for _ in range(2):
        run("npm", "run", "urban-structure:build", "--", "--fixture", str(FIXTURE), "--output", str(gold))
        run(sys.executable, "-m", "fabric.toyama_pulse_fabric.urban_structure", "--input", str(FIXTURE),
            "--contracts", str(schema), "--output", str(python))
    contract = load_contract(schema)
    rows = build_features(FIXTURE, contract)
    return contract, rows, gold, python


def test_contract(output):
    contract, rows, _, _ = output
    assert contract.key == ["location_id", "radius_m", "stat_reference_date"]
    assert contract.schema["x-schema-version"] == "1.0.0"
    assert contract.schema["properties"]["published_at_jst"]["pattern"] == r"\+09:00$"
    fields = {field["name"]: field for field in contract.spark["fields"]}
    assert all(not fields[key]["nullable"] for key in contract.key)
    assert fields["stat_reference_date"]["type"] == "date"
    assert fields["fetched_at_jst"]["type"] == "timestamp"
    assert fields["census_nearest_has_tram_track"]["nullable"]
    assert not fields["municipal_parking_count"]["nullable"]
    for column, bad in (("fetched_at_jst", "2025-02-02T00:00:00Z"), ("radius_m", 100), ("census_survey_year", 2026)):
        with pytest.raises(ValueError, match=column):
            contract.canonical(dict(rows[0], **{column: bad}))


def test_spatial_inputs_and_as_of(output):
    _, rows, _, _ = output
    near, wide = [row for row in rows if row["location_id"] == "synthetic-center"]
    assert (near["poi_total_count"], wide["poi_total_count"], wide["poi_deduplicated_count"]) == (2, 4, 2)
    assert clip_segment_length((-1000, 250), (1000, 250), 250) == 0
    assert clip_segment_length((-1000, 300), (1000, 300), 500) == pytest.approx(800)
    assert (near["road_total_length_m"], wide["road_total_length_m"]) == pytest.approx((750, 2220))
    assert (wide["census_matched_section_count"], wide["census_observed_section_count"]) == (3, 1)
    assert near["census_nearest_observed"] and near["census_nearest_has_tram_track"]
    assert near["census_nearest_peak_hour_jst"] == 8
    assert near["census_nearest_peak_hour_volume"] == 28
    inferred = next(row for row in rows if row["location_id"] == "synthetic-east")
    assert inferred["census_nearest_observed"] is False
    assert inferred["census_nearest_observation_hours"] is None
    assert inferred["census_nearest_peak_hour_jst"] == 16
    assert json.loads(inferred["census_nearest_hourly_json"])[7] == 15
    assert (wide["municipal_parking_count"], wide["municipal_parking_annual_usage"]) == (3, 6000)
    assert "富山市営4施設" in wide["municipal_parking_scope_note"]
    assert near["municipal_parking_nearest_distance_m"] == pytest.approx(50)

    targets = [dict(location_id="synthetic-center", as_of_at_jst=time, mesh_features="keep")
               for time in ("2025-02-01T00:00:00.000001+09:00", "2025-02-01T00:00:00.000002+09:00")]
    joined = join_urban_structure_as_of(targets, rows, 500)
    assert joined == [dict(targets[0], urban_structure=None), dict(targets[1], urban_structure=wide)]
    assert join_urban_structure_as_of(targets, [dict(wide, valid_until_date="2025-02-01")], 500)[1]["urban_structure"] is None
    assert join_urban_structure_as_of([dict(targets[1], location_id="absent")], rows, 500)[0]["urban_structure"] is None
    with pytest.raises(ValueError, match="Duplicate"):
        join_urban_structure_as_of(targets, rows + rows, 500)


def test_independent_parity_idempotency_and_parquet(output):
    contract, rows, gold, python = output
    assert len(rows) == 6 == len(contract.unique(rows))
    assert json.loads((python / f"{TABLE}.json").read_text()) == rows == build_features(FIXTURE, contract)
    materialized = json.loads((gold / f"{TABLE}.json").read_text())
    for actual, expected in zip(materialized, rows, strict=True):
        assert actual.keys() == expected.keys()
        for key, value in expected.items():
            if isinstance(value, float):
                assert actual[key] == pytest.approx(value, abs=1e-8, rel=1e-10)
            else:
                assert actual[key] == value
    script = """
import { readUrbanStructureParquet } from './dist/static-features/urban-structure/adapter.js';
console.log(JSON.stringify(await readUrbanStructureParquet(process.argv[1])));
"""
    parquet = gold / f"{TABLE}.parquet"
    assert parquet.read_bytes().startswith(b"PAR1")
    assert json.loads(run("node", "--input-type=module", "-e", script, str(parquet)).stdout) == materialized
