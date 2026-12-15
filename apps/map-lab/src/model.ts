export type DataClassification = "synthetic_fixture" | "real_building_pilot";
export type HeightMethod = "fixture_value" | "floors_estimate" | "official_document" | "open_dataset" | "unknown";
export type VerificationStatus = "source_verified" | "needs_review" | "unconfirmed" | "synthetic";

export interface BuildingProperties {
  building_id: string;
  zone?: string;
  name: string;
  data_classification: DataClassification;
  height_m: number | null;
  height_is_approximate?: boolean;
  num_floors: number | null;
  floors_source_id?: string | null;
  floors_method?: "official_document" | "open_dataset";
  floor_height_m: number | null;
  source: string;
  source_feature_id: string;
  method: HeightMethod;
  verification_status: VerificationStatus;
  height_reference: string | null;
  notes: string;
  estimate_blocked?: boolean;
  review_source_ids?: string[];
  address?: string;
  address_is_area_only?: boolean;
  height_source_id?: string | null;
  footprint_source_id?: string | null;
  source_url?: string | null;
  footprint_source_url?: string | null;
  footprint_match_status?: string;
  footprint_match_note?: string;
}

export interface BuildingFeature {
  type: "Feature";
  id: string;
  properties: BuildingProperties;
  geometry: { type: "Polygon"; coordinates: number[][][] } | { type: "MultiPolygon"; coordinates: number[][][][] };
}

export interface BuildingCollection {
  type: "FeatureCollection";
  features: BuildingFeature[];
}

export interface DataSource {
  id: string;
  title: string;
  source_url?: string | null;
  license?: string | null;
  license_url?: string | null;
  copyright_url?: string | null;
  attribution?: string | null;
  accessed_at?: string | null;
  source_published_at?: string | null;
  source_updated_at?: string | null;
}

export interface Manifest {
  dataset_id: string;
  zones?: Exclude<import("maplibre-gl").GeoJSONSourceSpecification["data"], string>;
  sites?: Exclude<import("maplibre-gl").GeoJSONSourceSpecification["data"], string>;
  streets?: Exclude<import("maplibre-gl").GeoJSONSourceSpecification["data"], string>;
  title?: string;
  description?: string;
  data_classification: DataClassification;
  source?: DataSource;
  sources?: DataSource[];
  feature_count?: number;
  bounds?: [number, number, number, number];
  accessed_at?: string | null;
  source_published_at?: string | null;
  osm_base_timestamp?: string | null;
  rendering: { fallback_height_m: number };
}

export const METHOD_LABELS: Record<HeightMethod, string> = {
  fixture_value: "合成の設定値",
  floors_estimate: "階数からの推定",
  official_document: "公式資料の公表値",
  open_dataset: "公開データの収録値",
  unknown: "未確認",
};

export const VERIFICATION_LABELS: Record<VerificationStatus, string> = {
  source_verified: "出典を確認済み",
  needs_review: "対応・値の確認が必要",
  unconfirmed: "未確認",
  synthetic: "合成データ",
};

export function collectionBounds(data: BuildingCollection): [number, number, number, number] {
  const points = data.features.flatMap((feature) => feature.geometry.type === "Polygon"
    ? feature.geometry.coordinates.flat()
    : feature.geometry.coordinates.flat(2));
  const longitude = points.map((point) => point[0]);
  const latitude = points.map((point) => point[1]);
  return [Math.min(...longitude), Math.min(...latitude), Math.max(...longitude), Math.max(...latitude)];
}

export function previewHeight(p: BuildingProperties, fallback: number, perFloor: number) {
  if (p.height_m !== null) return { render_height_m: p.height_m, render_method: p.method };
  if (p.data_classification === "real_building_pilot" && !p.estimate_blocked && p.num_floors && perFloor > 0) {
    return { render_height_m: p.num_floors * perFloor, render_method: "floors_estimate" as const };
  }
  return { render_height_m: fallback, render_method: "unknown" as const };
}

export function renderCollection(data: BuildingCollection, fallbackHeight: number, perFloor = 0) {
  return {
    type: "FeatureCollection" as const,
    features: data.features.map(feature => {
      const view = previewHeight(feature.properties, fallbackHeight, perFloor);
      return { ...feature, properties: {
        ...feature.properties, ...view, render_height_is_fallback: view.render_method === "unknown",
      }};
    }),
  };
}
