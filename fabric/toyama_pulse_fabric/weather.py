"""JMA obsdl numeric CSV normalization, with a separate auxiliary feed."""
import re
from datetime import datetime, timedelta

from .transform import csv_rows, decimal, hour_start, integer, parse_date, pedigree

METRICS = (
    ("気温", "air_temperature_c", "degC", False, False),
    ("降水量", "precipitation_mm", "mm", True, True),
    ("日照時間", "sunshine_hours", "h", True, True),
    ("降雪", "snowfall_cm", "cm", True, True),
    ("積雪", "snow_depth_cm", "cm", False, True),
)
METRIC_LABEL = re.compile(r"^(気温|降水量|日照時間|降雪|積雪)(?:\s*[(（].*[)）])?$")
QUALITY_CODES = {"8": "normal", "5": "quasi_normal", "4": "insufficient",
                 "2": "suspect", "1": "missing", "0": "unavailable"}
USABLE = {"normal", "quasi_normal", "no_phenomenon"}


def slot(instant, station, metric, unit, accumulated, raw, parsed, homogeneity, source, primary=True):
    if accumulated:
        instant -= timedelta(hours=1)
    day, hour = instant.date().isoformat(), instant.hour
    value, quality, absent = parsed
    return dict(station_id=station, observed_date_jst=day, hour_jst=hour,
                metric_key=metric, observed_at_jst=hour_start(day, hour), value=value, raw_value=raw, unit=unit,
                time_semantics="accumulated_hour_slot" if accumulated else "instant_at_hour_start",
                quality_flag=quality, phenomenon_absent=absent, homogeneity_number=homogeneity,
                is_primary_source=primary, **pedigree(source))


def instant_at(day, hour):
    if not 0 <= hour <= 24:
        raise ValueError(f"Invalid observation hour: {hour}")
    return datetime.fromisoformat(parse_date(day)) + timedelta(hours=hour)


def obsdl_instant(value):
    match = re.fullmatch(r"([0-9]{4})[/-]([0-9]{1,2})[/-]([0-9]{1,2})\s+([0-9]{1,2}):00(?::00)?", value.strip())
    if not match:
        raise ValueError(f"Expected a JMA hourly timestamp: {value!r}")
    year, month, day, hour = map(int, match.groups())
    return instant_at(f"{year:04d}-{month:02d}-{day:02d}", hour)


def obsdl_metrics(rows, station_name):
    header_index = next((i for i, row in enumerate(rows) if row and row[0].strip() in {"年月日時", "年月日 時刻"}), None)
    if header_index is None:
        raise ValueError("Missing JMA obsdl hourly header")
    header = rows[header_index]
    detail_index = next((i for i in range(header_index + 1, min(header_index + 4, len(rows)))
                         if rows[i] and not rows[i][0].strip()
                         and any(cell.strip() == "品質情報" for cell in rows[i])), None)
    if detail_index is None:
        raise ValueError("Missing JMA obsdl quality header")
    detail = rows[detail_index]
    subheaders = [row for row in rows[header_index + 1:detail_index] if any(cell.strip() for cell in row)]
    if any(len(row) != len(header) for row in [detail, *subheaders]):
        raise ValueError("Inconsistent JMA obsdl column counts")
    # The station header repeats the name for every value/quality column.
    stations = next((row for row in reversed(rows[:header_index]) if len(row) == len(header) and not row[0]), [])
    if len({name for name in stations[1:] if name}) > 1 and not station_name:
        raise ValueError("Multi-station JMA obsdl CSV requires an explicit station name")
    labels = {label: tuple(metric) for label, *metric in METRICS}
    groups = {}
    for index in range(1, len(header)):
        match = METRIC_LABEL.fullmatch(header[index].strip())
        if (not match or any(row[index].strip() for row in subheaders)
                or (station_name and stations and stations[index] != station_name)):
            continue
        metric = labels[match[1]]
        field = detail[index].strip()
        group = groups.setdefault(metric, {})
        if field in group:
            raise ValueError(f"Duplicate JMA obsdl column for {metric[0]}: {field}")
        group[field] = index
    if not groups or any("" not in group or "品質情報" not in group for group in groups.values()):
        raise ValueError("Missing JMA obsdl value or quality columns")
    return detail_index + 1, len(header), groups


def obsdl_value(raw, quality_code, phenomenon, supports_absence):
    if (quality_code not in QUALITY_CODES or phenomenon not in ("", "0", "1")
            or (phenomenon and not supports_absence)):
        raise ValueError(f"Invalid JMA obsdl quality or phenomenon: {quality_code!r}, {phenomenon!r}")
    quality = QUALITY_CODES[quality_code]
    value = decimal(raw) if raw.strip() else None
    if quality not in {"normal", "quasi_normal", "insufficient"}:
        return None, quality, None
    if value is None:
        raise ValueError(f"Invalid JMA obsdl numeric measurement: {raw!r}")
    absence = phenomenon == "1" if phenomenon else None
    if absence:
        if value != 0:
            raise ValueError(f"Nonzero JMA obsdl no-phenomenon measurement: {raw!r}")
        if quality == "normal":
            quality = "no_phenomenon"
    return value, quality, absence


def parse_obsdl(data, station, source, station_name=None):
    rows = csv_rows(data, "cp932")
    start, width, metrics = obsdl_metrics(rows, station_name)
    for row in rows[start:]:
        if not any(row):
            continue
        if len(row) != width:
            raise ValueError("Invalid JMA obsdl row width")
        instant = obsdl_instant(row[0])
        for (metric, unit, accumulated, supports_absence), group in metrics.items():
            raw = row[group[""]]
            quality = row[group["品質情報"]].strip()
            phenomenon = row[group["現象なし情報"]].strip() if "現象なし情報" in group else ""
            number = row[group["均質番号"]].strip() if "均質番号" in group else ""
            yield slot(instant, station, metric, unit, accumulated, raw,
                       obsdl_value(raw, quality, phenomenon, supports_absence),
                       integer(number) if number else None, source)


def parse_auxiliary(data, station, day, source):
    for raw_hour, condition, temperature, snow in csv_rows(data, "cp932"):
        hour = integer(raw_hour)
        if not 0 <= hour < 24:
            raise ValueError(f"Invalid auxiliary weather hour: {raw_hour}")
        for metric, raw, unit in (("air_temperature_c", temperature, "degC"), ("weather_label", condition, "text"),
                                  ("snow_depth_cm", snow, "cm")):
            value = decimal(raw) if raw and unit != "text" else None
            yield slot(instant_at(day, hour), station, metric, unit, False, raw,
                       (value, "unverified_auxiliary", None), None, source, primary=False)


def weather_rows(batch, sources):
    for entry in batch.index["weather"]:
        kind = entry["format"]
        if kind not in ("auxiliary", "obsdl"):
            raise ValueError(f"Unsupported weather format: {kind!r}")
        source = sources[entry["source_id"]]
        data = batch.read(entry["source_id"], entry["path"])
        station = batch.index["primary_weather_station_id"]
        if kind == "auxiliary":
            yield from parse_auxiliary(data, entry["station_id"], entry["date_jst"], source)
        else:
            yield from parse_obsdl(data, station, source, entry.get("station_name"))
