from datetime import date, datetime, time
from zoneinfo import ZoneInfo

TIMEZONE = "Asia/Tokyo"
JST = ZoneInfo(TIMEZONE)
CRS = "EPSG:4326"
SCHEMA_VERSION = "1.0.0"
CORE_HOURS = range(5, 24)

PEDESTRIAN_NOTE = "地点で観測した延べ通過カウントです。重複通過を含み、ユニーク人数や個人の移動経路は推定できません。"
TRANSIT_NOTE = "GTFS に基づく予定便数です。実乗客数や実運行実績とは区別します。"
RIPPLE_NOTE = "開催日と基準日の観測差分です。この比較からイベントの因果効果は推定できません。"
WALKING_NOTE = "直線距離を毎分80 mで換算した目安です。実際の徒歩経路や所要時間とは異なります。"
GOVERNANCE_NOTES = (PEDESTRIAN_NOTE, TRANSIT_NOTE, RIPPLE_NOTE, WALKING_NOTE)


def hour_start(day: date, hour: int) -> datetime:
    return datetime.combine(day, time(hour), JST)
