import { hourStart } from "../contracts/constants.js";
import { TransitValidityStatus } from "../contracts/enums.js";
import type { Row } from "./storage.js";

interface TransitFeed {
  uid: string;
  version: string;
  start: string;
  end: string;
  provenance: SourceIdentity;
}

export interface SourceIdentity {
  source_id: string;
  dataset_version: string;
  fetched_at_jst: string;
  data_classification: string;
}
export function pedigree(provenance: SourceIdentity): SourceIdentity {
  const { source_id, dataset_version, fetched_at_jst, data_classification } = provenance;
  return { source_id, dataset_version, fetched_at_jst, data_classification };
}

export function transitSlot(day: string, stopId: string, hour: number, feed: TransitFeed | undefined,
                            active: ReadonlySet<string>, trips: readonly Record<string, string>[], catalog: SourceIdentity): Row {
  return {
    stop_id: stopId, service_date_jst: day, hour_jst: hour, observed_at_jst: hourStart(day, hour),
    scheduled_departures: feed ? trips.length : null,
    active_service_ids: feed ? [...new Set([...active, ...trips.map((trip) => trip.service_id)])].sort() : null,
    route_ids: feed ? [...new Set(trips.map((trip) => trip.route_id))].sort() : null,
    feed_uid: feed?.uid ?? null, feed_version: feed?.version ?? null,
    feed_start_date: feed?.start ?? null, feed_end_date: feed?.end ?? null,
    validity_status: feed ? TransitValidityStatus.VALID : TransitValidityStatus.OUT_OF_FEED_VALIDITY,
    ...pedigree(feed?.provenance ?? catalog),
  };
}
