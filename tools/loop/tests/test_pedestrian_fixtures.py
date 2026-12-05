"""Verify deterministic anonymous synthetic pedestrian fixtures (Stage 1, offline)."""
import csv
import io
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[3]
SYNTH_DIR = ROOT / "data" / "fixtures" / "synthetic" / "pedestrian"
SAMPLES_DIR = ROOT / "data" / "samples" / "toyama-ai-camera"

HOUR_RE = re.compile(r"^(\d{1,2}):00$")


def parse_daily_csv(path: Path):
    raw = path.read_bytes()
    assert b"\r\n" in raw, f"expected CRLF in {path.name}"
    text = raw.decode("cp932")
    rows = [row for row in csv.reader(io.StringIO(text)) if row]
    assert rows[0][:2] == ["項目", "データ名"]
    assert rows[1][0] == "時間"

    hours = []
    for cell in rows[1][2:26]:
        match = HOUR_RE.match(cell.strip())
        assert match is not None, f"unexpected hour header: {cell!r}"
        hours.append(int(match.group(1)))
    assert hours == list(range(24))

    metrics = {}
    notices = []
    current_category = ""
    for row in rows[2:]:
        head = row[0].strip()
        if head.startswith("【お知らせ】"):
            notices.append(head)
            continue
        category = head or current_category
        current_category = category
        label = row[1].strip()
        values = [int(cell) for cell in row[2:26]]
        assert len(values) == 24
        metrics[(category, label)] = values

    return metrics, notices


def test_synthetic_fixtures_are_separated_and_anonymous():
    assert SYNTH_DIR.is_dir()
    assert SYNTH_DIR.resolve() != SAMPLES_DIR.resolve()

    registry = json.loads((SYNTH_DIR / "cameras.json").read_text(encoding="utf-8"))
    assert registry["dataClassification"] == "synthetic_fixture"
    assert registry["crs"] == "EPSG:4326"
    assert registry["timezone"] == "Asia/Tokyo"
    assert [cam["cameraId"] for cam in registry["cameras"]] == ["SYN_01", "SYN_02", "SYN_03"]

    forbidden_real_names = ("親水広場", "富山駅", "総曲輪", "アーバンプレイス", "SOGAWA")
    for path in SYNTH_DIR.iterdir():
        if not path.is_file() or path.name == "README.md":
            continue
        raw = path.read_bytes()
        text = raw.decode("utf-8-sig") if path.suffix == ".json" or raw.startswith(b"\xef\xbb\xbf") else raw.decode("cp932")
        for token in forbidden_real_names:
            assert token not in text, f"real location name {token!r} leaked into {path.name}"


def test_daily_standard_fixture_schema_and_invariants():
    metrics, notices = parse_daily_csv(SYNTH_DIR / "daily_standard.csv")
    assert len(metrics) == 16
    assert notices == []
    assert ("滞留時間", "30秒以上１分未満滞留人数") in metrics

    passing = metrics[("人流", "通行人数")]
    male = metrics[("性別", "男性")]
    female = metrics[("性別", "女性")]

    assert passing[0] > 0 and passing[4] > 0  # boundary spillover outside 05:00-23:00
    assert passing[1:4] == [0, 0, 0]
    assert passing[12] == 0
    assert all(m + f <= p for m, f, p in zip(male, female, passing))
    assert any(m + f < p for m, f, p in zip(male, female, passing))


def test_daily_directional_4way_fixture_partitions_passing_count():
    metrics, notices = parse_daily_csv(SYNTH_DIR / "daily_directional_4way.csv")
    assert len(metrics) == 10
    assert notices == []
    assert ("性別", "男性") not in metrics

    passing = metrics[("人流", "通行人数")]
    directions = [
        metrics[("通行人数", "東へ向かった人")],
        metrics[("通行人数", "西へ向かった人")],
        metrics[("通行人数", "南へ向かった人")],
        metrics[("通行人数", "北へ向かった人")],
    ]
    assert [sum(vals) for vals in zip(*directions)] == passing


def test_daily_underpass_6part_fixture_partitions_passing_count():
    metrics, notices = parse_daily_csv(SYNTH_DIR / "daily_underpass_6part.csv")
    assert len(metrics) == 22
    assert notices == []

    passing = metrics[("人流", "通行人数")]
    parts = [
        metrics[("通行人数", "南へ向かった人")],
        metrics[("通行人数", "北へ向かった人")],
        metrics[("エレベーター", "乗")],
        metrics[("エレベーター", "降")],
        metrics[("階段", "上")],
        metrics[("階段", "下")],
    ]
    assert [sum(vals) for vals in zip(*parts)] == passing


def test_daily_outage_notice_fixture_handles_unpadded_hours_and_notice_footer():
    metrics, notices = parse_daily_csv(SYNTH_DIR / "daily_outage_notice.csv")
    assert len(metrics) == 11
    assert sum(metrics[("人流", "通行人数")]) == 0
    assert len(notices) == 1
    assert "機器トラブル" in notices[0]


def test_db_export_day_fixture_captures_5_to_23_vs_24h_total_gap():
    raw = (SYNTH_DIR / "db_export_day.csv").read_bytes()
    assert raw.startswith(b"\xef\xbb\xbf")
    assert b"\r\n" not in raw

    rows = list(csv.reader(io.StringIO(raw.decode("utf-8-sig"))))
    assert rows[0] == ["観測地点", "SYN01_合成検証地点A"]
    assert rows[2][:3] == ["Day", "DayofWeek", "5:00"]
    assert rows[2][-3:] == ["Total(Male)", "Total(Female)", "Total"]

    day1 = rows[3]
    sum_5_to_23 = sum(int(v) for v in day1[2:21])
    total_24h = int(day1[23])
    assert total_24h > sum_5_to_23  # includes 00:00 and 04:00 counts
    assert int(rows[4][23]) == 0
