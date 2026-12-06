"""Storage-independent analytics and snapshot inspection ports."""
from datetime import date
from typing import Protocol

from toyama_pulse.contracts.models import (
    AnalyticsResult, Event, Location, PedestrianCount, PedestrianProfile, Provenance,
    RippleComparison, TransitHour, TramAccess, WeatherHour,
)

DateSelector = str | date


class AnalyticsRepository(Protocol):
    def describe_tables(self) -> dict[str, dict]: ...

    def get_provenance(self) -> list[Provenance]: ...

    def list_locations(self, location_type: str | None = None,
                       area_id: str | None = None) -> AnalyticsResult[Location]: ...

    def get_pedestrian_counts(
        self, location_id: str | None = None, date_from: DateSelector | None = None,
        date_to: DateSelector | None = None, hour_jst: int | None = None, core_hours_only: bool = False,
    ) -> AnalyticsResult[PedestrianCount]: ...

    def get_pedestrian_hourly_profile(self, location_id: str | None = None,
                                      core_hours_only: bool = True) -> AnalyticsResult[PedestrianProfile]: ...

    def get_transit_stop_hourly(self, target_date_jst: DateSelector,
                                stop_id: str | None = None) -> AnalyticsResult[TransitHour]: ...

    def get_weather_hourly(self, date_from: DateSelector | None = None, date_to: DateSelector | None = None,
                           station_id: str | None = None, include_auxiliary: bool = False
                           ) -> AnalyticsResult[WeatherHour]: ...

    def list_events(self, date_from: DateSelector | None = None,
                    date_to: DateSelector | None = None) -> AnalyticsResult[Event]: ...

    def get_location_tram_access(self, camera_location_id: str | None = None,
                                 max_distance_meters: float | None = None) -> AnalyticsResult[TramAccess]: ...

    def get_ripple_comparison(self, event_id: str,
                              require_weather_match: bool = False) -> AnalyticsResult[RippleComparison]: ...


class InspectableSnapshot(AnalyticsRepository, Protocol):
    @property
    def snapshot_metadata(self) -> dict: ...

    def read_table(self, name: str) -> list[dict]: ...
