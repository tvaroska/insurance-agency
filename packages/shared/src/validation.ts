import type { FieldError } from "./types";
import { validationError } from "./errors";

export function checkRequired(field: string, value: unknown): FieldError | null {
  if (value === null || value === undefined || value === "") {
    return { field, message: `${field} is required.`, code: "required" };
  }
  return null;
}

export function checkFormat(
  field: string,
  value: string | undefined | null,
  pattern: RegExp,
  message?: string,
): FieldError | null {
  if (value == null) return null;
  if (!pattern.test(value)) {
    return {
      field,
      message: message ?? `${field} has an invalid format.`,
      code: "invalid_format",
    };
  }
  return null;
}

export function isValidCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [yearStr, monthStr, dayStr] = value.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

export function checkCalendarDate(
  field: string,
  value: unknown,
  message?: string,
): FieldError | null {
  if (value == null) return null;
  if (!isValidCalendarDate(value)) {
    return {
      field,
      message: message ?? `${field} must be YYYY-MM-DD.`,
      code: "invalid_format",
    };
  }
  return null;
}

export function checkEnum(
  field: string,
  value: unknown,
  allowed: readonly string[],
): FieldError | null {
  if (value == null) return null;
  if (!allowed.includes(value as string)) {
    return {
      field,
      message: `${field} must be one of: ${allowed.join(", ")}.`,
      code: "invalid_enum",
    };
  }
  return null;
}

export function checkRange(
  field: string,
  value: number | undefined | null,
  opts: { min?: number; max?: number },
): FieldError | null {
  if (value == null) return null;
  if (typeof value !== "number" || Number.isNaN(value)) {
    return { field, message: `${field} must be a valid number.`, code: "invalid_format" };
  }
  if (opts.min !== undefined && value < opts.min) {
    return { field, message: `${field} must be at least ${opts.min}.`, code: "out_of_range" };
  }
  if (opts.max !== undefined && value > opts.max) {
    return { field, message: `${field} must be at most ${opts.max}.`, code: "out_of_range" };
  }
  return null;
}

export function checkMaxLength(
  field: string,
  value: string | undefined | null,
  max: number,
): FieldError | null {
  if (value == null) return null;
  if (typeof value !== "string") {
    return { field, message: `${field} must be a string.`, code: "invalid_format" };
  }
  if (value.length > max) {
    return {
      field,
      message: `${field} must be at most ${max} characters.`,
      code: "too_long",
    };
  }
  return null;
}

export const US_STATE_CODES = new Set([
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL",
  "GA", "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME",
  "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH",
  "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI",
  "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI",
  "WY", "PR", "VI", "GU", "AS", "MP",
]);

export function checkUsStateCode(
  field: string,
  value: unknown,
  message = `${field} must be a valid 2-letter uppercase US state code.`,
): FieldError | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !US_STATE_CODES.has(value)) {
    return { field, message, code: "invalid_format" };
  }
  return null;
}

export function checkNonSentinelClientId(field: string, value: unknown): FieldError | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.toLowerCase() === "unknown") {
    return {
      field,
      message: `${field} cannot be blank or the placeholder sentinel 'unknown'.`,
      code: "invalid_format",
    };
  }
  return null;
}

const UNSAFE_RESOURCE_ID_RE = /[/?#\\\s%]|\.\./;

/**
 * Validates a single URL path segment (e.g. `client_id`, `claim_id`) before embedding it
 * in internal service-to-service URLs, rejecting traversal/query/fragment characters.
 */
export function encodeSafeResourceSegment(field: string, value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0 || UNSAFE_RESOURCE_ID_RE.test(value)) {
    throw validationError([
      {
        field,
        message: `${field} must be a non-empty single resource identifier without path traversal characters.`,
        code: "invalid_format",
      },
    ]);
  }
  return encodeURIComponent(value);
}

export function throwIfErrors(errors: (FieldError | null)[]): void {
  const actual = errors.filter((e): e is FieldError => e !== null);
  if (actual.length > 0) {
    throw validationError(actual);
  }
}
