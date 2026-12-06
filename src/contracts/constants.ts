export const TIMEZONE = "Asia/Tokyo";
export const CRS = "EPSG:4326";
export const SCHEMA_VERSION = "1.0.0";
export const CORE_HOURS = Array.from({ length: 19 }, (_, index) => index + 5);
export const PEDESTRIAN_NOTE = "地点で観測した延べ通過カウントです。重複通過を含み、ユニーク人数や個人の移動経路は推定できません。";
export const TRANSIT_NOTE = "GTFS に基づく予定便数です。実乗客数や実運行実績とは区別します。";
export const RIPPLE_NOTE = "開催日と基準日の観測差分です。この比較からイベントの因果効果は推定できません。";
export const WALKING_NOTE = "直線距離を毎分80 mで換算した目安です。実際の徒歩経路や所要時間とは異なります。";
export const GOVERNANCE_NOTES = [PEDESTRIAN_NOTE, TRANSIT_NOTE, RIPPLE_NOTE, WALKING_NOTE];

export function hourStart(day: string, hour: number): string {
  return `${day}T${String(hour).padStart(2, "0")}:00:00+09:00`;
}
