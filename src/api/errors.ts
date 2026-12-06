import { SnapshotIntegrityError, SnapshotUnavailableError } from "../adapters/snapshot-errors.js";

const STATUS = {
  INVALID_QUERY_PARAMETER: 400,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  SNAPSHOT_UNAVAILABLE: 503,
  SNAPSHOT_INTEGRITY_ERROR: 500,
  INTERNAL_ERROR: 500,
} as const;
export type ApiErrorCode = keyof typeof STATUS;
export interface ErrorDetail {
  field?: string;
  reason: string;
}

export interface ErrorResponse {
  error: { code: ApiErrorCode; message: string; details?: ErrorDetail[] };
  requestId?: string;
}

export class ApiError extends Error {
  constructor(readonly code: ApiErrorCode, message: string, readonly details?: ErrorDetail[]) {
    super(message);
  }

  get statusCode() {
    return STATUS[this.code];
  }
}

export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof SnapshotUnavailableError) {
    return new ApiError("SNAPSHOT_UNAVAILABLE", "The analytics snapshot is temporarily unavailable.");
  }
  if (error instanceof SnapshotIntegrityError) {
    return new ApiError("SNAPSHOT_INTEGRITY_ERROR", "The analytics snapshot failed an integrity check.");
  }
  return new ApiError("INTERNAL_ERROR", "The analytics request could not be completed.");
}
