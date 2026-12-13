"""Synthetic inputs for fitting weather correction strengths by location."""

import csv
from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from tools.forecast import site_weights

COLUMNS = ("period", "date", "location_id", "hour", "rain_mm", "forecast_mm", "actual",
           "chronos", "calibrated", "combined", "forecast_only", "morning_forecast")


def sample(day, site="01", hour=13, **extras):
    return {"period": "winter" if day <= "2026-03-31" else "summer",
            "date": day, "location_id": site, "hour": hour, "rain_mm": "",
            "forecast_mm": 0, "actual": 100, "chronos": 100, "calibrated": 100,
            "combined": 110, "forecast_only": 120, "morning_forecast": 80, **extras}


def save(path, rows):
    with path.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fieldnames=COLUMNS)
        writer.writeheader()
        writer.writerows(rows)
    return path


def load(path):
    with path.open(newline="", encoding="utf-8") as stream:
        return list(csv.DictReader(stream))


def test_site_weights_use_unique_training_days_and_validate_holdout(tmp_path):
    training = [
        sample("2025-10-31", actual=125),  # Outside the declared winter window.
        sample("2025-11-01"),
        sample("2025-11-01", hour=23),
        sample("2026-02-01", forecast_mm="", actual=125),
        sample("2026-03-31", actual=100, forecast_mm=0.6),
        sample("2026-03-31", site="02", actual=125, forecast_mm=0.7),
    ]
    # A deliberately incorrect upstream period label confirms that dates control the split.
    holdout = [
        sample("2026-04-01", period="winter", actual=150),
        sample("2026-04-01", hour=14, forecast_mm="", actual=150),
        sample("2026-04-01", site="03", actual=150),
    ]
    files = [save(tmp_path / "training.csv", training), save(tmp_path / "holdout.csv", holdout)]
    out = tmp_path / "out"
    site_weights.run(files, out)
    weights = {(row["location_id"], row["model"]): row for row in load(out / "weights.csv")}
    for method in site_weights.METHODS:
        row = weights["01", method]
        assert (row["training_days"], row["training_slots"]) == ("2", "3")
        assert float(row["selected_alpha"]) == 0
        assert float(row["alpha"]) == pytest.approx(60 / 62)
        assert float(weights["03", method]["alpha"]) == 1
    assert float(weights["02", "forecast_only"]["selected_alpha"]) == 1.25
    assert float(weights["02", "morning_forecast"]["selected_alpha"]) == 0
    assert float(weights["all", "forecast_only"]["alpha"]) == 0
    exported = load(out / "forecasts.csv")
    assert list(exported[0]) == [*COLUMNS, *site_weights.ADDED_FIELDS]
    original = [{column: row[column] for column in COLUMNS} for row in exported]
    assert original == [{column: str(row[column]) for column in COLUMNS} for row in holdout]
    assert float(exported[0]["global_forecast_only"]) == 100
    assert float(exported[0]["site_forecast_only"]) == pytest.approx(100 + 20 * 60 / 62)
    assert float(exported[0]["site_morning_forecast"]) == pytest.approx(100 - 20 * 60 / 62)
    for method in site_weights.METHODS:
        assert float(exported[1][f"site_{method}"]) == float(exported[1][method])
        assert float(exported[1][f"global_{method}"]) == float(exported[1][method])
        assert float(exported[2][f"site_{method}"]) == float(exported[2][method])

    save(files[1], [{**row, "actual": 25} for row in holdout])
    recheck = tmp_path / "recheck"
    site_weights.run(files, recheck)
    assert (out / "weights.csv").read_bytes() == (recheck / "weights.csv").read_bytes()
    updated = load(recheck / "forecasts.csv")
    assert [{k: v for k, v in row.items() if k != "actual"} for row in exported] == [
        {k: v for k, v in row.items() if k != "actual"} for row in updated
    ]


def test_ties_preserve_strength_and_empty_training_falls_back(tmp_path):
    rows = [
        sample("2025-11-01", actual=110, site="02", forecast_only=100),
        sample("2025-11-01", actual=180, site="03", forecast_mm=""),
        sample("2026-09-01", site="02"),
        sample("2026-09-01", site="03"),
    ]
    out = tmp_path / "out"
    site_weights.run([save(tmp_path / "valid.csv", rows)], out)
    weights = {(row["location_id"], row["model"]): row for row in load(out / "weights.csv")}
    assert float(weights["02", "forecast_only"]["selected_alpha"]) == 1
    assert weights["03", "forecast_only"]["training_days"] == "0"
    assert float(weights["03", "forecast_only"]["alpha"]) == 1
    assert site_weights.apply_alpha(100, 0, 1.25) == 0


def test_duplicate_slots_and_existing_output_are_rejected(tmp_path):
    row = sample("2026-02-01")
    first = save(tmp_path / "first.csv", [row])
    second = save(tmp_path / "second.csv", [{**row, "forecast_mm": ""}])
    out = tmp_path / "out"
    with pytest.raises(ValueError, match="Duplicate forecast slot"):
        site_weights.run([first, second], out)
    assert not out.exists()
    out.mkdir()
    path = out / "weights.csv"
    path.write_text("keep this")
    with pytest.raises(FileExistsError):
        site_weights.run([first], out)
    assert path.read_text() == "keep this"


@pytest.mark.parametrize(("field", "value"), [
    ("date", "2026-02-30"),
    ("hour", 12),
    ("hour", 24),
    ("location_id", ""),
    ("forecast_mm", -1),
    ("rain_mm", "NaN"),
    ("actual", ""),
    ("chronos", "Infinity"),
    ("forecast_only", -5),
    ("morning_forecast", ""),
])
def test_invalid_inputs_are_rejected_before_writing(tmp_path, field, value):
    path = save(tmp_path / "invalid.csv", [sample("2026-09-03", **{field: value})])
    out = tmp_path / "out"
    with pytest.raises(ValueError, match="invalid.csv:2:"):
        site_weights.run([path], out)
    assert not out.exists()
