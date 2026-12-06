"""JMA tabular and numeric CSV normalization, with a separate auxiliary feed."""
import re
from datetime import datetime, timedelta

from .transform import csv_records, csv_rows, decimal, hour_start, integer, parse_date, pedigree

METRICS = (
    ("気温", "temperatureCRaw", "air_temperature_c", "degC", False, False),
    ("降水量", "precipitationMmRaw", "precipitation_mm", "mm", True, True),
    ("日照時間", "sunshineHoursRaw", "sunshine_hours", "h", True, True),
    ("積雪", "snowDepthCmRaw", "snow_depth_cm", "cm", False, True),
)
QUALITY_CODES = {"8": "normal", "5": "quasi_normal", "4": "insufficient",
                 "2": "suspect", "1": "missing", "0": "unavailable"}
USABLE = {"normal", "quasi_normal", "no_phenomenon"}


def weather_value(raw, supports_absence):
    value = raw.strip()
    if value in ("", "×", "///"):
        return None, "missing" if value == "×" else "unavailable", None
    if "#" in value:
        return None, "suspect", None
    if value == "--":
        if not supports_absence:
            raise ValueError("No-phenomenon mark for an unsupported metric")
        return 0.0, "no_phenomenon", True
    quality = "quasi_normal" if value.endswith(")") else "insufficient" if value.endswith("]") else "normal"
    value = decimal(value.rstrip(")]"))
    return value, quality, False if supports_absence and value > 0 else None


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


def parse_etrn(data, station, source):
    for row in csv_records(data):
        fixture = "年月日" in row
        instant = instant_at(row["年月日" if fixture else "dateJst"], integer(row["時" if fixture else "hourJst"]))
        for label, extract_key, metric, unit, accumulated, supports_absence in METRICS:
            raw = row[label if fixture else extract_key]
            homogeneity = row.get(label + "均質番号")
            yield slot(instant, station, metric, unit, accumulated, raw, weather_value(raw, supports_absence),
                       integer(homogeneity) if homogeneity else None, source)


def obsdl_instant(value):
    match = re.fullmatch(r"(\d{4})[/-](\d{1,2})[/-](\d{1,2})\s+(\d{1,2}):00(?::00)?", value.strip())
    if not match:
        raise ValueError(f"Expected a JMA hourly timestamp: {value!r}")
    year, month, day, hour = map(int, match.groups())
    return instant_at(f"{year:04d}-{month:02d}-{day:02d}", hour)


def obsdl_metrics(rows, station_name):
    header_index = next((i for i, row in enumerate(rows) if row and row[0].strip() in {"年月日時", "年月日 時刻"}), None)
    if header_index is None:
        raise ValueError("Missing JMA obsdl hourly header")
    header, detail = rows[header_index:header_index + 2]
    if len(header) != len(detail):
        raise ValueError("Inconsistent JMA obsdl column counts")
    # The station header repeats the name for every value/quality column.
    stations = next((row for row in reversed(rows[:header_index]) if len(row) == len(header) and not row[0]), [])
    if len({name for name in stations[1:] if name}) > 1 and not station_name:
        raise ValueError("Multi-station JMA obsdl CSV requires an explicit station name")
    labels = {label: (metric, unit, accumulated, supports_absence)
              for label, _, metric, unit, accumulated, supports_absence in METRICS}
    label_pattern = re.compile(r"^(気温|降水量|日照時間|積雪)(?:\s*[(（].*[)）])?$")
    groups = {}
    for index in range(1, len(header)):
        match = label_pattern.fullmatch(header[index].strip())
        if not match or (station_name and stations and stations[index] != station_name):
            continue
        metric = labels[match[1]]
        field = detail[index].strip()
        group = groups.setdefault(metric, {})
        if field in group:
            raise ValueError(f"Duplicate JMA obsdl column for {metric[0]}: {field}")
        group[field] = index
    if not groups or any("" not in group or "品質情報" not in group for group in groups.values()):
        raise ValueError("Missing JMA obsdl value or quality columns")
    return header_index + 2, len(header), groups


def obsdl_value(raw, quality_code, phenomenon, supports_absence):
    if quality_code == "":
        return weather_value(raw, supports_absence)
    if quality_code not in QUALITY_CODES or phenomenon not in ("", "0", "1"):
        raise ValueError(f"Invalid JMA obsdl quality or phenomenon: {quality_code!r}, {phenomenon!r}")
    quality = QUALITY_CODES[quality_code]
    if quality not in {"normal", "quasi_normal", "insufficient"}:
        return None, quality, None
    value, _, raw_absence = weather_value(raw, supports_absence)
    if value is None or (phenomenon and not supports_absence):
        raise ValueError(f"Invalid JMA obsdl numeric measurement: {raw!r}")
    absence = phenomenon == "1" if phenomenon else raw_absence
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
        source = sources[entry["source_id"]]
        data = batch.read(entry["source_id"], entry["path"])
        kind = entry["format"]
        station = batch.index["primary_weather_station_id"]
        if kind == "auxiliary":
            yield from parse_auxiliary(data, entry["station_id"], entry["date_jst"], source)
        elif kind == "obsdl":
            yield from parse_obsdl(data, station, source, entry.get("station_name"))
        else:
            yield from parse_etrn(data, station, source)
