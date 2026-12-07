import json
import math
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
FIXTURE = ROOT / "data/fixtures/synthetic/mesh-plus"
sys.path.insert(0, str(ROOT))

from fabric.toyama_pulse_fabric.contracts import read_json
from fabric.toyama_pulse_fabric.mesh_plus import (
    TABLES, build_features, circle_meshes, circle_rectangle_area, filter_as_of, join_static_features_as_of,
    kml_meshes, load_contracts,
)


@pytest.fixture(scope="module")
def artifacts(tmp_path_factory):
    directory = tmp_path_factory.mktemp("mesh-plus")
    schema = directory / "contracts"
    gold = directory / "gold"
    subprocess.run(["npm", "run", "build"], cwd=ROOT, check=True, capture_output=True)
    for command, flags in (
        ("mesh-plus:contracts", ["--output", str(schema)]),
        ("mesh-plus:build", ["--fixture", str(FIXTURE), "--output", str(gold)]),
        ("mesh-plus:build", ["--fixture", str(FIXTURE), "--output", str(gold)]),
    ):
        subprocess.run(["npm", "run", command, "--", *flags], cwd=ROOT, check=True, capture_output=True)
    return load_contracts(schema), gold


@pytest.fixture(scope="module")
def output(artifacts):
    contracts, _ = artifacts
    cameras = read_json(FIXTURE / "locations.json")["cameras"]
    return build_features(FIXTURE / "manifest.json", FIXTURE, cameras, contracts)


def test_export_keys_nullability_and_jst(artifacts, output):
    contracts, _ = artifacts
    for name, primary_key in zip(TABLES, (["mesh_code_250m", "stat_reference_date"],
                                          ["location_id", "radius_m", "stat_reference_date"]), strict=True):
        contract = contracts[name]
        assert contract.key == primary_key
        assert contract.schema["$schema"] == "https://json-schema.org/draft/2020-12/schema"
        assert contract.schema["properties"]["fetched_at_jst"]["pattern"] == r"\+09:00$"
        fields = {field["name"]: field for field in contract.spark["fields"]}
        assert fields["published_at_jst"]["type"] == "timestamp"
        assert fields["valid_until_date"]["type"] == "date"
        assert fields["valid_until_date"]["nullable"]
        assert all(not fields[key]["nullable"] for key in primary_key)
        with pytest.raises(ValueError, match="published_at_jst"):
            contract.canonical(dict(output[name][0], published_at_jst="2021-08-01T01:00:00Z"))
    location_contract = contracts[TABLES[1]]
    with pytest.raises(ValueError, match="radius_m"):
        location_contract.canonical(dict(output[TABLES[1]][0], radius_m=300))


def test_geometry_coverage_and_suppression(output):
    assert [code for code, _, _ in kml_meshes((FIXTURE / "r3.kml").read_bytes())] == [
        "6041000014", "6041000023", "6041000032", "6041000041",
    ]
    assert circle_rectangle_area(0, 0, 250, 250, 250) == pytest.approx(math.pi * 250**2 / 4)
    assert circle_rectangle_area(250, 0, 500, 250, 250) == 0
    for radius in (250, 500):
        assert sum(area for _, area, _ in circle_meshes(141.00625, 40 + 2 / 480, radius)) == pytest.approx(math.pi * radius**2)
    profiles = {row["mesh_code_250m"]: row for row in output[TABLES[0]] if row["stat_year_label"] == "R7"}
    assert profiles["6041000023"]["population_total"] == 0
    assert profiles["6041000023"]["social_change_net"] == -7
    assert profiles["6041000023"]["commercial_walk_flag"] is False
    assert profiles["6041000032"]["population_total"] is None
    rows = output[TABLES[1]]
    assert all(row["valid_mesh_count"] + row["missing_mesh_count"] == row["intersecting_mesh_count"] for row in rows)
    assert all(row["coverage_ratio"] == 0 and row["population_weighted_sum"] is None
               for row in rows if row["location_id"] == "synthetic-outside")


def test_python_idempotency_typescript_parity_and_parquet(artifacts, output):
    contracts, gold = artifacts
    cameras = read_json(FIXTURE / "locations.json")["cameras"]
    second = build_features(FIXTURE / "manifest.json", FIXTURE, cameras, contracts)
    assert second == output
    for name, contract in contracts.items():
        assert len(contract.unique(output[name])) == len(output[name])
        expected = read_json(gold / f"{name}.json")
        assert len(output[name]) == len(expected)
        for row, other in zip(output[name], expected, strict=True):
            assert set(row) == set(other)
            for key, value in row.items():
                if type(value) is float:
                    assert other[key] == pytest.approx(value, abs=1e-8, rel=1e-10), (name, key)
                else:
                    assert other[key] == value, (name, key)
        parquet = gold / f"{name}.parquet"
        assert parquet.read_bytes().startswith(b"PAR1")
        script = """
import { connect, select, sqlString } from './dist/adapters/storage.js';
const [dir, file] = process.argv.slice(1);
const { db, close } = await connect([dir]);
try { console.log(JSON.stringify(await select(db, 'SELECT * FROM read_parquet(' + sqlString(file) + ')'))); }
finally { close(); }
"""
        result = subprocess.run(["node", "--input-type=module", "-e", script, str(gold), str(parquet)], cwd=ROOT,
                                check=True, capture_output=True, text=True)
        def index(rows):
            return {tuple(row[key] for key in contract.key): row for row in rows}

        assert index(json.loads(result.stdout)) == index(expected)



def test_as_of_for_forecast_joins(output):
    rows = output[TABLES[1]]
    early = "2025-09-01T00:00:00.000001+09:00"
    boundary = "2025-09-01T00:00:00.000002+09:00"
    targets = [dict(location_id=key, as_of_at_jst=as_of, target_at_jst="2025-09-02T00:00:00+09:00", target=3)
               for key, as_of in (("synthetic-center", early), ("synthetic-center", boundary), ("unmatched", boundary))]
    joined = join_static_features_as_of(targets, rows, 500)
    assert [{key: row[key] for key in target} for row, target in zip(joined, targets, strict=True)] == targets
    assert joined[0]["mesh_features"]["stat_reference_date"] == "2021-06-30"
    assert joined[1]["mesh_features"]["stat_reference_date"] == "2025-06-30"
    assert joined[1]["mesh_features"]["radius_m"] == 500
    assert joined[2]["mesh_features"] is None
    row = joined[1]["mesh_features"]
    assert not filter_as_of([dict(row, stat_reference_date="2025-09-02")], boundary)
    assert not filter_as_of([dict(row, valid_until_date="2025-09-01")], boundary)
    with pytest.raises(ValueError, match="JST"):
        filter_as_of(rows, "2025-09-01T00:00:00Z")
