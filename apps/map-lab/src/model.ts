export type HeightMethod = "fixture_value" | "floors_estimate" | "unknown";

export interface BuildingProperties {
  building_id: string;
  name: string;
  data_classification: "synthetic_fixture";
  height_m: number | null;
  num_floors: number | null;
  floor_height_m: number | null;
  source: string;
  source_feature_id: string;
  method: HeightMethod;
  verification_status: "synthetic" | "unconfirmed";
  height_reference: string | null;
  notes: string;
}

export interface BuildingFeature {
  type: "Feature";
  id: string;
  properties: BuildingProperties;
  geometry: { type: "Polygon"; coordinates: number[][][] };
}

export interface BuildingCollection {
  type: "FeatureCollection";
  features: BuildingFeature[];
}

export interface Manifest {
  dataset_id: string;
  data_classification: "synthetic_fixture";
  source: { id: string; title: string };
  rendering: { fallback_height_m: number };
}

export const METHOD_LABELS: Record<HeightMethod, string> = {
  fixture_value: "合成の設定値",
  floors_estimate: "階数からの推定",
  unknown: "未確認",
};

export function renderCollection(data: BuildingCollection, fallbackHeight: number) {
  return {
    type: "FeatureCollection" as const,
    features: data.features.map((feature) => ({
      ...feature,
      properties: {
        ...feature.properties,
        render_height_m: feature.properties.height_m ?? fallbackHeight,
        render_height_is_fallback: feature.properties.height_m === null,
      },
    })),
  };
}
