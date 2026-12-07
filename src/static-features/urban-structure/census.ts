import { join } from "node:path";
import { csvRows } from "../../adapters/normalization.js";
import { readJson } from "../../adapters/storage.js";
import type { CoordinatePrecision } from "../../contracts/enums.js";
import type { CensusSection } from "./features.js";

interface CensusReference {
  id: string;
  longitude: number;
  latitude: number;
  observed: boolean;
  coordinatePrecision: CoordinatePrecision;
  coordinateSourceUrl: string;
  coordinateSourceFetchedAt: string;
  basis: string;
}

const readLayout = (root: string, name: string, width: number, first: string) => {
  const [header, ...rows] = csvRows(join(root, name), "cp932");
  if (header.length !== width || header[0] !== first || rows.some((row) => row.length && row.length !== width)) {
    throw new Error(`Unexpected R3 CSV layout: ${name}`);
  }
  return rows.filter((row) => row.length).map((row) => row.map((value) => value.trim()));
};

function metric(value: string) {
  if (!value) return null;
  if (!/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(Number(value))) {
    throw new Error(`Invalid R3 census metric: ${value}`);
  }
  return Number(value);
}

function hourlyProfiles(rows: string[][]) {
  const byUnit = new Map<string, Map<string, string[]>>();
  for (const row of rows) {
    const key = `${row[0]}:${row[1]}`;
    const group = byUnit.get(key) ?? new Map<string, string[]>();
    const series = `${row[9]}:${row[10]}`;
    if (group.has(series)) throw new Error(`Repeated census hourly series: ${key}/${series}`);
    group.set(series, row);
    byUnit.set(key, group);
  }
  return byUnit;
}

export function normalizeCensus(root: string, masterPath: string) {
  const base = readLayout(root, "kasyo16.csv", 159, "交通調査基本区間番号").filter((row) => row[18] === "16201");
  const profiles = hourlyProfiles(readLayout(root, "zkntrf16.csv", 37, "都道府県指定市コード"));
  const { crs, surveyYear, sections } =
    readJson<{ crs: string; surveyYear: number; sections: CensusReference[] }>(masterPath);
  const indexed = new Map(base.map((row) => [row[0], row]));
  if (crs !== "EPSG:4326" || surveyYear !== 2021 || indexed.size !== 635 || base.length !== indexed.size ||
      !sections.length || new Set(sections.map(({ id }) => id)).size !== sections.length) {
    throw new Error("Unexpected Toyama R3 coverage");
  }

  const normalized = sections.map((ref): CensusSection => {
    const row = indexed.get(ref.id);
    if (!row) throw new Error(`Unknown census basic section: ${ref.id}`);
    const directions = [[row[34], row[32], row[35], row[37]], [row[46], row[44], row[47], row[49]]]
      .filter(([status]) => status !== "");
    const observed = directions.length ? directions.every(([status, observationId, reused, day]) =>
      status === "1" && observationId === ref.id && reused === "0" && day.startsWith("2021")) : null;
    if ((observed === true) !== ref.observed) throw new Error(`Census observation flag disagrees with master: ${ref.id}`);
    const volumeStatus = observed ? "r3_local_observed" : directions.length === 0 ? null
      : directions.every(([status]) => status === "1") ? "r3_observed_elsewhere" : "not_r3_observed";
    const observationModes = [row[36], row[48]].filter((mode) => mode);
    const observationHours = (volumeStatus === "r3_local_observed" || volumeStatus === "r3_observed_elsewhere") &&
      observationModes.length && observationModes.every((mode) => mode === "1" || mode === "2")
      ? (observationModes.every((mode) => mode === "2") ? 24 : 12) : null;
    const group = profiles.get(`${row[30]}:${row[31]}`);
    const series = ["1:1", "1:2", "2:1", "2:2"].map((key) => group?.get(key));
    const hourly = group && series.every((record) => record !== undefined)
      ? Array.from({ length: 24 }, (_, hour) => {
        const values = series.map((record) => metric(record![11 + (hour + 17) % 24]));
        return values.some((value) => value === null) ? null : values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
      }) : null;
    const total12h = metric(row[58]);
    if (hourly && hourly.slice(7, 19).every((count) => count !== null) &&
        hourly.slice(7, 19).reduce<number>((sum, count) => sum + (count ?? 0), 0) !== total12h) {
      throw new Error(`Census hourly and daytime totals disagree: ${ref.id}`);
    }
    return {
      id: ref.id, longitude: ref.longitude, latitude: ref.latitude, observed, volumeStatus, observationHours,
      volume12h: total12h, volume24h: metric(row[61]), congestion: metric(row[65]),
      roadWidth: metric(row[112]), sidewalkWidth: metric(row[131]), lanes: metric(row[122]),
      tram: row[146] ? ["1", "2", "3"].includes(row[146]) : null,
      hourly,
    };
  });
  return {
    sections: normalized,
    summary: {
      municipality: "16201", sections: base.length, matched: normalized.length,
      unmatched: base.length - normalized.length, observed_local_matched: normalized.filter((row) => row.observed).length,
      published_code_1: base.filter((row) => row[34] === "1" && row[46] === "1").length,
      published_code_2: base.filter((row) => row[34] === "2" && row[46] === "2").length,
      published_no_volume: base.filter((row) => !row[34] && !row[46]).length,
    },
  };
}
