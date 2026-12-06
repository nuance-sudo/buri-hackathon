"""Typed repository results and their JSON-ready API representation."""
from dataclasses import dataclass, fields
from datetime import date, datetime, time
from enum import StrEnum

from .constants import JST


def _camel_case(name):
    head, *rest = name.split("_")
    return head + "".join(part.capitalize() for part in rest)


def _json_value(value):
    if isinstance(value, Serializable):
        return value.to_dict()
    if isinstance(value, datetime):
        return value.astimezone(JST).isoformat()
    if isinstance(value, (date, time)):
        return value.isoformat()
    if isinstance(value, StrEnum):
        return str(value)
    if isinstance(value, (list, tuple)):
        return [_json_value(item) for item in value]
    return value


class Serializable:
    def to_dict(self):
        return {_camel_case(field.name): _json_value(getattr(self, field.name)) for field in fields(self)}


@dataclass(frozen=True, kw_only=True)
class Provenance(Serializable):
    source_id: str
    dataset_version: str
    domain: str
    source_name: str
    source_url: str
    license_note: str
    attribution_text: str
    data_classification: str
    fetched_at_jst: datetime
    content_sha256: str
    notes: str


@dataclass(frozen=True, kw_only=True)
class SourcedRow(Serializable):
    data_classification: str
    source_id: str
    dataset_version: str
    fetched_at_jst: datetime


@dataclass(frozen=True, kw_only=True)
class Location(SourcedRow):
    location_id: str
    location_type: str
    display_name: str
    area_id: str
    crs: str
    longitude: float
    latitude: float
    coordinate_precision: str
    coordinate_basis_note: str
    camera_count: int | None
    schema_variant: str | None
    supports_attributes: bool | None
    direction_breakdown_type: str | None


@dataclass(frozen=True, kw_only=True)
class PedestrianCount(SourcedRow):
    location_id: str
    observed_date_jst: date
    hour_jst: int
    observed_at_jst: datetime
    passing_count: int | None
    male_count: int | None
    female_count: int | None
    age_0_count: int | None
    age_10_count: int | None
    age_20_count: int | None
    age_30_count: int | None
    age_40_count: int | None
    age_50_count: int | None
    age_60_count: int | None
    age_70_plus_count: int | None
    dwell_30s_1m_count: int | None
    dwell_1m_5m_count: int | None
    dwell_5m_15m_count: int | None
    dwell_15m_30m_count: int | None
    dwell_30m_plus_count: int | None
    dir_east_count: int | None
    dir_west_count: int | None
    dir_south_count: int | None
    dir_north_count: int | None
    elevator_up_count: int | None
    elevator_down_count: int | None
    stairs_up_count: int | None
    stairs_down_count: int | None
    is_core_observation_hour: bool
    quality_flag: str
    notice_text: str | None


@dataclass(frozen=True, kw_only=True)
class PedestrianProfile(Serializable):
    location_id: str
    calendar_day_type: str
    day_of_week_iso: int
    hour_jst: int
    is_core_observation_hour: bool
    average_passing_count: float | None
    total_passing_count: int | None
    valid_sample_count: int
    missing_sample_count: int
    zero_sample_count: int
    data_classification: str


@dataclass(frozen=True, kw_only=True)
class TransitHour(SourcedRow):
    stop_id: str
    service_date_jst: date
    hour_jst: int
    observed_at_jst: datetime
    scheduled_departures: int | None
    active_service_ids: list[str] | None
    route_ids: list[str] | None
    feed_uid: str | None
    feed_version: str | None
    feed_start_date: date | None
    feed_end_date: date | None
    validity_status: str


@dataclass(frozen=True, kw_only=True)
class WeatherHour(SourcedRow):
    station_id: str
    observed_date_jst: date
    hour_jst: int
    metric_key: str
    observed_at_jst: datetime
    value: float | None
    raw_value: str | None
    unit: str
    time_semantics: str
    quality_flag: str
    phenomenon_absent: bool | None
    homogeneity_number: int | None
    is_primary_source: bool


@dataclass(frozen=True, kw_only=True)
class EventSession(Serializable):
    session_date_jst: date
    start_time_jst: str | None
    end_time_jst: str | None
    time_precision: str
    baseline_date_jst: date | None
    comparison_camera_id: str | None
    comparison_window_start_jst: str | None
    comparison_window_end_jst: str | None

    def to_dict(self):
        result = super().to_dict()
        result["dateJst"] = result.pop("sessionDateJst")
        return result


@dataclass(frozen=True, kw_only=True)
class Event(Serializable):
    event_id: str
    event_name: str
    time_precision: str
    venue_location_id: str
    nearby_camera_ids: list[str]
    data_classification: str
    source_url: str
    source_fetched_at_jst: datetime
    source_id: str
    dataset_version: str
    notes: str
    sessions: list[EventSession]


@dataclass(frozen=True, kw_only=True)
class TramAccess(Serializable):
    camera_location_id: str
    stop_location_id: str
    distance_meters: float
    estimated_walk_minutes: float
    distance_rank: int
    data_classification: str


@dataclass(frozen=True, kw_only=True)
class RippleComparison(Serializable):
    event_id: str
    event_date_jst: date
    baseline_date_jst: date
    location_id: str
    hour_jst: int
    observed_count: int | None
    baseline_count: int | None
    delta_count: int | None
    delta_rate: float | None
    weather_matched: bool | None
    event_precip_mm: float | None
    baseline_precip_mm: float | None
    valid_hour_slot: bool
    causal_disclaimer: str
    data_classification: str


@dataclass(frozen=True, kw_only=True)
class AnalyticsResult[T: Serializable](Serializable):
    timezone: str
    crs: str
    data_classification: str | tuple[str, ...]
    provenance: list[Provenance]
    notes: tuple[str, ...]
    items: list[T]
