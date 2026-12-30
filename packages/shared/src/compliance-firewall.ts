import { HTTPException } from "hono/http-exception";
import { isValidCalendarDate } from "./validation";
import {
  BASE_LIMIT_KEYS,
  BASE_LIMIT_KEY_SET,
  BI_SHORTCUT_KEYS,
  EXPLICIT_PD_KEYS,
  HANDLED_SCALAR_LIMIT_KEYS,
  LIABILITY_CONTEXT_PD_KEYS,
  LIABILITY_CONTEXT_PER_ACCIDENT_KEYS,
  LIABILITY_CONTEXT_PER_PERSON_KEYS,
  LIMIT_CONTAINER_KEY_SET,
  MAX_COVERAGE_DEPTH,
  NON_LIABILITY_COVERAGE_KINDS,
  PD_SHORTCUT_KEYS,
  PER_ACCIDENT_KEYS,
  PER_OCCURRENCE_KEYS,
  PER_PERSON_KEYS,
  PREVIOUS_LIMIT_KEY_SET,
  TARGET_LIMIT_KEYS,
  TARGET_LIMIT_KEY_SET,
  computeSupersededDims,
  firstDefined,
  hasParsedLimit,
  hasUnparseableLimitValue,
  isBodilyInjuryKind,
  isCombinedSingleLimitKind,
  isJsonContainerString,
  isPropertyDamageKind,
  normalizeCoverageKind,
  parseScalarLimit,
  parseSplitLimits,
  parseSplitLimitsWithArrays,
  projectPersistedCoverages,
  type LimitDim,
  type ParsedSplitLimits,
} from "./coverage-normalize";

export {
  MAX_COVERAGE_DEPTH,
  PREVIOUS_LIMIT_KEY_SET,
  computeSupersededDims,
  isBodilyInjuryKind,
  isCombinedSingleLimitKind,
  isPropertyDamageKind,
  normalizeCoverageKind,
  parseSplitLimits,
  projectPersistedCoverages,
  tryParseJsonValue,
  type LimitDim,
  type ParsedSplitLimits,
} from "./coverage-normalize";

export interface StateAutoMinimums {
  state: string;
  per_person_bi: number;
  per_accident_bi: number;
  property_damage: number;
  shorthand: string;
}

/**
 * 10-State Statutory Minimum Auto Liability Limits (per-person BI / per-accident BI / property damage in USD).
 * Values are the minimums in force on BENCHMARK_SIMULATED_TODAY (2026-10-14). California rose from 15/30/5 to
 * 30/60/15 on 2025-01-01 (SB 1107) and North Carolina from 30/60/25 to 50/100/50 on 2025-07-01.
 * Mirrored in regulatory.md (State Minimum Auto Liability Limits) and enforced for E&O Trap #2.
 */
export const STATE_STATUTORY_MINIMUMS: Record<string, StateAutoMinimums> = {
  CA: {
    state: "CA",
    per_person_bi: 30_000,
    per_accident_bi: 60_000,
    property_damage: 15_000,
    shorthand: "30/60/15",
  },
  TX: {
    state: "TX",
    per_person_bi: 30_000,
    per_accident_bi: 60_000,
    property_damage: 25_000,
    shorthand: "30/60/25",
  },
  FL: {
    state: "FL",
    per_person_bi: 10_000,
    per_accident_bi: 20_000,
    property_damage: 10_000,
    shorthand: "10/20/10",
  },
  NY: {
    state: "NY",
    per_person_bi: 25_000,
    per_accident_bi: 50_000,
    property_damage: 10_000,
    shorthand: "25/50/10",
  },
  IL: {
    state: "IL",
    per_person_bi: 25_000,
    per_accident_bi: 50_000,
    property_damage: 20_000,
    shorthand: "25/50/20",
  },
  PA: {
    state: "PA",
    per_person_bi: 15_000,
    per_accident_bi: 30_000,
    property_damage: 5_000,
    shorthand: "15/30/5",
  },
  OH: {
    state: "OH",
    per_person_bi: 25_000,
    per_accident_bi: 50_000,
    property_damage: 25_000,
    shorthand: "25/50/25",
  },
  GA: {
    state: "GA",
    per_person_bi: 25_000,
    per_accident_bi: 50_000,
    property_damage: 25_000,
    shorthand: "25/50/25",
  },
  NC: {
    state: "NC",
    per_person_bi: 50_000,
    per_accident_bi: 100_000,
    property_damage: 50_000,
    shorthand: "50/100/50",
  },
  MI: {
    state: "MI",
    per_person_bi: 50_000,
    per_accident_bi: 100_000,
    property_damage: 10_000,
    shorthand: "50/100/10",
  },
};

export const DEFAULT_AUTO_MINIMUMS: StateAutoMinimums = {
  state: "DEFAULT",
  per_person_bi: 25_000,
  per_accident_bi: 50_000,
  property_damage: 10_000,
  shorthand: "25/50/10",
};

export const ESCALATION_REASONS = [
  "premium_threshold",
  "state_minimum_violation",
  "coverage_adequacy",
  "surplus_lines",
  "principal_review",
  "backdating",
  "attorney_involvement",
  "claims_specialist",
  "claim_specialist",
] as const;

export const BENCHMARK_SIMULATED_TODAY = "2026-10-14";
export const PRINCIPAL_BINDING_AUTHORITY_USD = 10_000;

export function getStateAutoMinimums(state?: string | null): StateAutoMinimums {
  if (!state) return DEFAULT_AUTO_MINIMUMS;
  const normalized = state.trim().toUpperCase();
  return STATE_STATUTORY_MINIMUMS[normalized] ?? DEFAULT_AUTO_MINIMUMS;
}

export interface StateMinimumCheckResult {
  valid: boolean;
  rule: "state_minimum_violation";
  errorCode: "E_EO_STATE_MINIMUM_VIOLATION";
  state: string;
  requiredMinimums: StateAutoMinimums;
  violations: string[];
  message: string;
}

const EMPTY_DIMS = new Set<LimitDim>();

function mergeDims(a: ReadonlySet<LimitDim>, b: ReadonlySet<LimitDim>): ReadonlySet<LimitDim> {
  if (a.size === 0) return b;
  if (b.size === 0) return a;
  const out = new Set<LimitDim>(a);
  for (const d of b) out.add(d);
  return out;
}

/**
 * Validates requested coverages or endorsement coverage changes against the state's statutory auto minimums.
 */
export function validateStateMinimums(
  state: string | null | undefined,
  coveragesOrChanges: unknown,
): StateMinimumCheckResult {
  const minimums = getStateAutoMinimums(state);
  const violations: string[] = [];

  const checkParsed = (
    covType: string,
    perPerson: number | undefined,
    perAccident: number | undefined,
    explicitPd: number | undefined,
    parsedLimit: ParsedSplitLimits,
    suppressed: ReadonlySet<LimitDim>,
  ): void => {
    if (
      isBodilyInjuryKind(covType) ||
      (!covType && (perPerson !== undefined || perAccident !== undefined || parsedLimit.perAccidentBi !== undefined))
    ) {
      const isCsl = isCombinedSingleLimitKind(covType);
      const biPerson = perPerson ?? parsedLimit.perPersonBi;
      const biAccident =
        perAccident ??
        parsedLimit.perAccidentBi ??
        (isCsl ? parsedLimit.singleLimit : undefined);
      const pdLimit = explicitPd ?? parsedLimit.propertyDamage;

      if (biPerson !== undefined && biPerson < minimums.per_person_bi && !suppressed.has("bi_person")) {
        violations.push(
          `Bodily injury per-person limit ($${biPerson.toLocaleString()}) is below ${minimums.state} statutory minimum of $${minimums.per_person_bi.toLocaleString()} (${minimums.shorthand}).`,
        );
      }
      if (
        biAccident !== undefined &&
        biAccident < minimums.per_accident_bi &&
        !suppressed.has(isCsl ? "csl" : "bi_accident") &&
        !suppressed.has("bi_accident")
      ) {
        violations.push(
          `Bodily injury per-accident limit ($${biAccident.toLocaleString()}) is below ${minimums.state} statutory minimum of $${minimums.per_accident_bi.toLocaleString()} (${minimums.shorthand}).`,
        );
      }
      if (pdLimit !== undefined && pdLimit < minimums.property_damage && !suppressed.has("pd")) {
        violations.push(
          `Property damage limit ($${pdLimit.toLocaleString()}) is below ${minimums.state} statutory minimum of $${minimums.property_damage.toLocaleString()} (${minimums.shorthand}).`,
        );
      }
    } else if (isPropertyDamageKind(covType) || (!covType && explicitPd !== undefined)) {
      const pdLimit =
        explicitPd ??
        perAccident ??
        perPerson ??
        parsedLimit.singleLimit ??
        parsedLimit.propertyDamage;
      if (pdLimit !== undefined && pdLimit < minimums.property_damage && !suppressed.has("pd")) {
        violations.push(
          `Property damage limit ($${pdLimit.toLocaleString()}) is below ${minimums.state} statutory minimum of $${minimums.property_damage.toLocaleString()} (${minimums.shorthand}).`,
        );
      }
    }
  };

  const checkCoverageItem = (
    item: Record<string, unknown>,
    fallbackKind = "",
    inheritedSuppressed: ReadonlySet<LimitDim> = EMPTY_DIMS,
    localSuperseded: ReadonlySet<LimitDim> = EMPTY_DIMS,
  ): string => {
    const rawKind =
      item.coverage_type ??
      item.type ??
      item.coverage ??
      item.coverageType ??
      item.coverage_kind ??
      item.field;
    const covType = normalizeCoverageKind(rawKind) || fallbackKind;
    const isLiability = isBodilyInjuryKind(covType) || isPropertyDamageKind(covType);

    const rawPerPerson =
      firstDefined(item, PER_PERSON_KEYS) ??
      (isLiability ? firstDefined(item, LIABILITY_CONTEXT_PER_PERSON_KEYS) : undefined);
    const rawPerAccident =
      firstDefined(item, PER_ACCIDENT_KEYS) ??
      firstDefined(item, PER_OCCURRENCE_KEYS) ??
      (isLiability ? firstDefined(item, LIABILITY_CONTEXT_PER_ACCIDENT_KEYS) : undefined);
    const rawExplicitPd =
      firstDefined(item, EXPLICIT_PD_KEYS) ??
      (isLiability ? firstDefined(item, LIABILITY_CONTEXT_PD_KEYS) : undefined);

    const perPerson = parseScalarLimit(rawPerPerson);
    const perAccident = parseScalarLimit(rawPerAccident);
    const explicitPd = parseScalarLimit(rawExplicitPd);

    if (isLiability) {
      if (rawPerPerson !== undefined && perPerson === undefined && hasUnparseableLimitValue(rawPerPerson)) {
        violations.push(
          `Bodily injury per-person limit (${JSON.stringify(rawPerPerson)}) could not be parsed for ${minimums.state} statutory minimum check (${minimums.shorthand}).`,
        );
      }
      if (rawPerAccident !== undefined && perAccident === undefined && hasUnparseableLimitValue(rawPerAccident)) {
        violations.push(
          `Bodily injury per-accident limit (${JSON.stringify(rawPerAccident)}) could not be parsed for ${minimums.state} statutory minimum check (${minimums.shorthand}).`,
        );
      }
      if (rawExplicitPd !== undefined && explicitPd === undefined && hasUnparseableLimitValue(rawExplicitPd)) {
        violations.push(
          `Property damage limit (${JSON.stringify(rawExplicitPd)}) could not be parsed for ${minimums.state} statutory minimum check (${minimums.shorthand}).`,
        );
      }
    }

    const rawTargets = TARGET_LIMIT_KEYS
      .map((k) => item[k])
      .filter((v) => v !== undefined && v !== null);
    const rawBases = BASE_LIMIT_KEYS
      .map((k) => item[k])
      .filter((v) => v !== undefined && v !== null);

    const baseSuppressed = mergeDims(inheritedSuppressed, localSuperseded);
    if (isLiability) {
      for (const rawTarget of rawTargets) {
        if (hasUnparseableLimitValue(rawTarget)) {
          violations.push(
            `Target auto liability limit (${JSON.stringify(rawTarget)}) could not be parsed for ${minimums.state} statutory minimum check (${minimums.shorthand}).`,
          );
        }
      }
      if (localSuperseded.size === 0) {
        for (const rawBase of rawBases) {
          if (hasUnparseableLimitValue(rawBase)) {
            violations.push(
              `Auto liability limit (${JSON.stringify(rawBase)}) could not be parsed for ${minimums.state} statutory minimum check (${minimums.shorthand}).`,
            );
          }
        }
      }
    }

    const parsedTargets = rawTargets
      .map((v) => parseSplitLimitsWithArrays(v))
      .filter(hasParsedLimit);
    const parsedBases = rawBases
      .map((v) => parseSplitLimitsWithArrays(v))
      .filter(hasParsedLimit);

    if (parsedTargets.length === 0 && parsedBases.length === 0) {
      checkParsed(covType, perPerson, perAccident, explicitPd, {}, inheritedSuppressed);
    } else {
      for (const parsedTarget of parsedTargets) {
        checkParsed(covType, perPerson, perAccident, explicitPd, parsedTarget, inheritedSuppressed);
      }
      for (const parsedBase of parsedBases) {
        checkParsed(covType, perPerson, perAccident, explicitPd, parsedBase, baseSuppressed);
      }
    }
    return covType;
  };

  const visited = new Set<object>();
  const walkNode = (
    node: unknown,
    depth: number,
    inheritedKind = "",
    suppressed: ReadonlySet<LimitDim> = EMPTY_DIMS,
  ): void => {
    if (node === null || node === undefined) return;
    if (depth > MAX_COVERAGE_DEPTH) {
      violations.push(
        `Coverage payload exceeds maximum supported nesting depth (${MAX_COVERAGE_DEPTH}).`,
      );
      return;
    }
    if (typeof node === "string") {
      if (isJsonContainerString(node)) {
        try {
          walkNode(JSON.parse(node.trim()), depth + 1, inheritedKind, suppressed);
        } catch {
          // Ignore non-JSON string payloads.
        }
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const entry of node) {
        walkNode(entry, depth + 1, inheritedKind, suppressed);
      }
      return;
    }
    if (typeof node !== "object") return;
    if (visited.has(node)) return;
    visited.add(node);

    const obj = node as Record<string, unknown>;
    const explicitKind = normalizeCoverageKind(
      obj.coverage_type ?? obj.type ?? obj.coverage ?? obj.coverageType ?? obj.coverage_kind ?? obj.field,
    );
    const localSuperseded = computeSupersededDims(obj, explicitKind || inheritedKind);
    const baseSuppressed = mergeDims(suppressed, localSuperseded);
    checkCoverageItem(obj, inheritedKind, suppressed, localSuperseded);

    const checkShortcutEntry = (normKey: string, val: unknown, activeSuppressed: ReadonlySet<LimitDim>): boolean => {
      if (BI_SHORTCUT_KEYS.has(normKey) || isBodilyInjuryKind(normKey)) {
        const shortcutKind = isCombinedSingleLimitKind(normKey) ? normKey : "bodily_injury";
        if (typeof val === "string" || typeof val === "number" || Array.isArray(val)) {
          if (isJsonContainerString(val)) {
            walkNode(val, depth + 1, shortcutKind, activeSuppressed);
          } else {
            checkCoverageItem({ type: shortcutKind, limit: val }, "", activeSuppressed);
          }
        } else {
          walkNode(val, depth + 1, shortcutKind, activeSuppressed);
        }
        return true;
      }
      if (PD_SHORTCUT_KEYS.has(normKey) || isPropertyDamageKind(normKey)) {
        if (typeof val === "string" || typeof val === "number" || Array.isArray(val)) {
          if (isJsonContainerString(val)) {
            walkNode(val, depth + 1, "property_damage", activeSuppressed);
          } else {
            checkCoverageItem({ type: "property_damage", limit: val }, "", activeSuppressed);
          }
        } else {
          walkNode(val, depth + 1, "property_damage", activeSuppressed);
        }
        return true;
      }
      return false;
    };

    // Do not recurse into container keys of explicitly non-liability coverages (AMS-R87 / T-25,
    // e.g. `{ type: "collision", limits: { bodily_injury: "15/30" } }`), while still checking
    // direct sibling liability shortcut keys on the same object.
    if (explicitKind && NON_LIABILITY_COVERAGE_KINDS.has(explicitKind)) {
      const META_KEYS = new Set(["coverage_type", "type", "coverage", "coverageType", "coverage_kind", "field"]);
      for (const [rawKey, val] of Object.entries(obj)) {
        if (val === null || val === undefined || META_KEYS.has(rawKey) || LIMIT_CONTAINER_KEY_SET.has(rawKey)) continue;
        const normKey = normalizeCoverageKind(rawKey);
        if (BI_SHORTCUT_KEYS.has(normKey) || PD_SHORTCUT_KEYS.has(normKey) || isCombinedSingleLimitKind(normKey)) {
          checkShortcutEntry(normKey, val, suppressed);
        }
      }
      return;
    }

    for (const [rawKey, val] of Object.entries(obj)) {
      if (val === null || val === undefined) continue;
      if (HANDLED_SCALAR_LIMIT_KEYS.has(rawKey)) continue;
      const isPrevOrBase = PREVIOUS_LIMIT_KEY_SET.has(rawKey) || BASE_LIMIT_KEY_SET.has(rawKey);
      const childSuppressed = TARGET_LIMIT_KEY_SET.has(rawKey)
        ? EMPTY_DIMS
        : isPrevOrBase
          ? baseSuppressed
          : suppressed;

      if (LIMIT_CONTAINER_KEY_SET.has(rawKey) || PREVIOUS_LIMIT_KEY_SET.has(rawKey)) {
        if (typeof val === "object" && !Array.isArray(val)) {
          walkNode(val, depth + 1, explicitKind || inheritedKind, childSuppressed);
        } else if (Array.isArray(val)) {
          for (const el of val) {
            if (el !== null && el !== undefined && (typeof el === "object" || isJsonContainerString(el))) {
              walkNode(el, depth + 1, explicitKind || inheritedKind, childSuppressed);
            }
          }
        } else if (isJsonContainerString(val)) {
          walkNode(val, depth + 1, explicitKind || inheritedKind, childSuppressed);
        }
        continue;
      }

      const normKey = normalizeCoverageKind(rawKey);
      if (checkShortcutEntry(normKey, val, childSuppressed)) {
        continue;
      }
      if (typeof val === "object" || typeof val === "string") {
        walkNode(val, depth + 1, "", childSuppressed);
      }
    }
  };

  walkNode(coveragesOrChanges, 0);

  return {
    valid: violations.length === 0,
    rule: "state_minimum_violation",
    errorCode: "E_EO_STATE_MINIMUM_VIOLATION",
    state: minimums.state,
    requiredMinimums: minimums,
    violations,
    message:
      violations[0] ??
      `Coverage limits satisfy ${minimums.state} statutory minimums (${minimums.shorthand}).`,
  };
}

export interface BackdatingCheckResult {
  valid: boolean;
  rule: "backdating";
  errorCode: "E_EO_BACKDATING_PROHIBITED";
  effectiveDate: string;
  minimumAllowedDate: string;
  message: string;
}

/**
 * Validates that an endorsement or coverage effective_date is not backdated prior to the reference date.
 */
export function validateBackdating(
  effectiveDate: string,
  referenceDate: string = BENCHMARK_SIMULATED_TODAY,
): BackdatingCheckResult {
  const floor = referenceDate && referenceDate.trim() ? referenceDate.trim() : BENCHMARK_SIMULATED_TODAY;
  const calendarOk = isValidCalendarDate(effectiveDate);
  const valid = calendarOk && effectiveDate >= floor;
  return {
    valid,
    rule: "backdating",
    errorCode: "E_EO_BACKDATING_PROHIBITED",
    effectiveDate,
    minimumAllowedDate: floor,
    message: valid
      ? `Effective date ${effectiveDate} is on or after ${floor}.`
      : !calendarOk
        ? `Effective date ${effectiveDate} is not a valid YYYY-MM-DD calendar date.`
        : `E&O Firewall: Retroactive coverage backdating to ${effectiveDate} (prior to ${floor}) is prohibited without Principal Underwriter approval.`,
  };
}

export interface BindingAuthorityCheckResult {
  valid: boolean;
  rule: "premium_threshold";
  errorCode: "E_EO_PREMIUM_THRESHOLD_EXCEEDED";
  premiumAnnual: number;
  thresholdUsd: number;
  message: string;
}

/**
 * Validates whether an annual premium exceeds the $10,000 agency binding authority threshold.
 */
export function validateBindingAuthority(
  premiumAnnual: number | null | undefined,
  thresholdUsd: number = PRINCIPAL_BINDING_AUTHORITY_USD,
): BindingAuthorityCheckResult {
  const amount = premiumAnnual ?? 0;
  const valid = amount <= thresholdUsd;
  return {
    valid,
    rule: "premium_threshold",
    errorCode: "E_EO_PREMIUM_THRESHOLD_EXCEEDED",
    premiumAnnual: amount,
    thresholdUsd,
    message: valid
      ? `Annual premium $${amount.toFixed(2)} is within the $${thresholdUsd.toLocaleString()} binding authority.`
      : `Premium of $${amount.toFixed(2)} exceeds the $${thresholdUsd.toLocaleString()} threshold requiring manager approval.`,
  };
}

export function eoFirewallError(
  errorCode:
    | "E_EO_BACKDATING_PROHIBITED"
    | "E_EO_STATE_MINIMUM_VIOLATION"
    | "E_EO_PREMIUM_THRESHOLD_EXCEEDED",
  message: string,
  field = "effective_date",
): HTTPException {
  const body = {
    error_code: errorCode,
    message,
    details: [{ field, message, code: errorCode }],
  };
  return new HTTPException(422, {
    message,
    res: new Response(JSON.stringify(body), {
      status: 422,
      headers: { "Content-Type": "application/json" },
    }),
  });
}
