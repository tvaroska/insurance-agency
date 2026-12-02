import { HTTPException } from "hono/http-exception";
import { isValidCalendarDate } from "./validation";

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

function normalizeLimitNumber(val: number): number {
  if (val > 0 && val < 1000) {
    return val * 1000;
  }
  return val;
}

function parseSingleLimitPart(rawPart: string): number | undefined {
  const trimmed = rawPart.trim();
  if (!trimmed) return undefined;
  const suffixMatch = trimmed.match(/(million|mil|m|thousand|k)\s*$/i);
  const suffix = suffixMatch?.[1]?.toLowerCase();
  const numericText = (suffixMatch ? trimmed.slice(0, suffixMatch.index) : trimmed).replace(
    /[^0-9.-]/g,
    "",
  );
  if (!numericText) return undefined;
  const num = Number(numericText);
  if (Number.isNaN(num) || num < 0) return undefined;
  if (suffix === "m" || suffix === "mil" || suffix === "million") {
    return num * 1_000_000;
  }
  if (suffix === "k" || suffix === "thousand") {
    return num * 1_000;
  }
  return normalizeLimitNumber(num);
}

function parseScalarLimit(raw: unknown): number | undefined {
  if (typeof raw === "number" && !Number.isNaN(raw)) {
    return raw >= 0 ? normalizeLimitNumber(raw) : undefined;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.includes("/")) return undefined;
    return parseSingleLimitPart(trimmed);
  }
  return undefined;
}

/**
 * Parses split-limit strings such as "30/60/25", "15000/30000", "1M/1M/1M", or "25000".
 * Per AMS-R86 / RTR-R43, positive amounts under 1,000 are interpreted as thousands of dollars.
 */
export function parseSplitLimits(raw: unknown): {
  perPersonBi?: number;
  perAccidentBi?: number;
  propertyDamage?: number;
  singleLimit?: number;
} {
  if (typeof raw === "number" && !Number.isNaN(raw)) {
    if (raw < 0) return {};
    const norm = normalizeLimitNumber(raw);
    return { singleLimit: norm, perPersonBi: norm };
  }
  if (typeof raw !== "string" || !raw.trim()) {
    return {};
  }
  const parts = raw
    .split("/")
    .map(parseSingleLimitPart)
    .filter((n): n is number => n !== undefined && n >= 0);

  if (parts.length === 1) {
    return { singleLimit: parts[0], perPersonBi: parts[0] };
  }
  if (parts.length === 2) {
    return { perPersonBi: parts[0], perAccidentBi: parts[1] };
  }
  if (parts.length >= 3) {
    return {
      perPersonBi: parts[0],
      perAccidentBi: parts[1],
      propertyDamage: parts[2],
    };
  }
  return {};
}

function parseSplitLimitsWithArrays(raw: unknown): ReturnType<typeof parseSplitLimits> {
  if (Array.isArray(raw)) {
    const parts = raw
      .map(parseScalarLimit)
      .filter((n): n is number => n !== undefined && n >= 0);
    if (parts.length === 1) return { singleLimit: parts[0], perPersonBi: parts[0] };
    if (parts.length === 2) return { perPersonBi: parts[0], perAccidentBi: parts[1] };
    if (parts.length >= 3) {
      return { perPersonBi: parts[0], perAccidentBi: parts[1], propertyDamage: parts[2] };
    }
    return {};
  }
  return parseSplitLimits(raw);
}

const BODILY_INJURY_KINDS = new Set([
  "bodily_injury",
  "bodily_injury_liability",
  "bi",
  "bi_limit",
  "bi_limits",
  "bi_liability",
  "bi_liability_limits",
  "liability_bi",
  "bi_pd",
  "bi_and_pd",
  "liability",
  "liability_limit",
  "liability_limits",
  "auto_liability",
  "auto_liability_bi",
  "auto_liability_bodily_injury",
  "bodily_injury_and_property_damage",
  "bipd",
  "split_limit",
  "split_limits",
  "combined_single_limit",
  "combined_single_limit_csl",
  "combined_single_limits",
  "single_limit",
  "csl",
]);

const CSL_KINDS = new Set([
  "csl",
  "combined_single_limit",
  "combined_single_limit_csl",
  "combined_single_limits",
  "single_limit",
]);

const PROPERTY_DAMAGE_KINDS = new Set([
  "property_damage",
  "property_damage_liability",
  "property_damage_limit",
  "property_damage_limits",
  "pd",
  "pd_liability",
  "liability_pd",
  "auto_property_damage",
  "auto_liability_pd",
  "auto_liability_property_damage",
]);

const NON_LIABILITY_COVERAGE_KINDS = new Set([
  "collision",
  "comprehensive",
  "comp",
  "uninsured_motorist",
  "uninsured_motorists",
  "um",
  "underinsured_motorist",
  "underinsured_motorists",
  "uim",
  "um_uim",
  "medical_payments",
  "medpay",
  "med_pay",
  "pip",
  "personal_injury_protection",
  "rental",
  "rental_reimbursement",
  "towing",
  "roadside",
  "roadside_assistance",
  "glass",
  "full_glass",
  "gap",
  "loan_lease_payoff",
  "dwelling",
  "personal_property",
  "loss_of_use",
  "business_property",
  "business_income",
  "general_liability",
  "cyber",
  "epli",
  "workers_compensation",
  "umbrella",
]);

const BI_SHORTCUT_KEYS = new Set([
  "bodily_injury_limit",
  "bodily_injury_limits",
  "bodily_injury",
  "bodily_injury_liability",
  "bi_limit",
  "bi_limits",
  "bi_liability",
  "bi_liability_limits",
  "liability_bi",
  "bi",
  "liability",
  "liability_limit",
  "liability_limits",
  "auto_liability",
  "auto_liability_limit",
  "auto_liability_limits",
  "auto_liability_bi",
  "auto_liability_bodily_injury",
  "csl",
  "combined_single_limit",
  "combined_single_limit_csl",
]);

const PD_SHORTCUT_KEYS = new Set([
  "property_damage_limit",
  "property_damage_limits",
  "property_damage",
  "property_damage_liability",
  "pd_limit",
  "pd_limits",
  "pd_liability",
  "liability_pd",
  "auto_liability_pd",
  "auto_liability_property_damage",
  "pd",
]);

function normalizeCoverageKind(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function isBodilyInjuryKind(covType: string): boolean {
  if (!covType) return false;
  if (covType.includes("uninsured") || covType.includes("underinsured")) return false;
  if (BODILY_INJURY_KINDS.has(covType)) return true;
  return (
    /(?:^|_)(?:bodily_injury|bi_liability|liability_bi|combined_single_limit|csl)(?:$|_)/.test(
      covType,
    ) || false
  );
}

function isPropertyDamageKind(covType: string): boolean {
  if (!covType) return false;
  if (covType.includes("uninsured") || covType.includes("underinsured")) return false;
  if (PROPERTY_DAMAGE_KINDS.has(covType)) return true;
  return /(?:^|_)(?:property_damage|pd_liability|liability_pd)(?:$|_)/.test(covType);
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

/**
 * Validates requested coverages or endorsement coverage changes against the state's statutory auto minimums.
 */
export function validateStateMinimums(
  state: string | null | undefined,
  coveragesOrChanges: unknown,
): StateMinimumCheckResult {
  const minimums = getStateAutoMinimums(state);
  const violations: string[] = [];

  const checkCoverageItem = (item: Record<string, unknown>, fallbackKind = ""): string => {
    const rawKind =
      item.coverage_type ??
      item.type ??
      item.coverage ??
      item.coverageType ??
      item.coverage_kind ??
      item.field;
    const covType = normalizeCoverageKind(rawKind) || fallbackKind;

    const perPerson = parseScalarLimit(
      item.per_person_limit ??
        item.per_person ??
        item.perPersonLimit ??
        item.perPerson ??
        item.each_person_limit ??
        item.each_person ??
        item.eachPerson ??
        item.bi_per_person ??
        item.biPerPerson,
    );
    const perAccident =
      parseScalarLimit(
        item.per_accident_limit ??
          item.per_accident ??
          item.perAccidentLimit ??
          item.perAccident ??
          item.each_accident_limit ??
          item.each_accident ??
          item.eachAccident ??
          item.bi_per_accident ??
          item.biPerAccident,
      ) ??
      parseScalarLimit(
        item.per_occurrence_limit ??
          item.per_occurrence ??
          item.perOccurrenceLimit ??
          item.perOccurrence,
      );
    const explicitPd = parseScalarLimit(
      item.property_damage_limit ??
        item.propertyDamageLimit ??
        item.pd_limit ??
        item.pdLimit,
    );
    const rawLimitVal =
      item.limit ??
      item.limits ??
      item.new_limit ??
      item.new_limits ??
      item.newLimit ??
      item.newLimits ??
      item.value ??
      item.new_value ??
      item.newValue ??
      item.to ??
      item.amount;
    const parsedLimit = parseSplitLimitsWithArrays(rawLimitVal);

    if (
      isBodilyInjuryKind(covType) ||
      (!covType && (perPerson !== undefined || perAccident !== undefined || parsedLimit.perAccidentBi !== undefined))
    ) {
      const isCombinedSingleLimit =
        CSL_KINDS.has(covType) || covType.includes("combined_single_limit");
      const biPerson = perPerson ?? parsedLimit.perPersonBi;
      const biAccident =
        perAccident ??
        parsedLimit.perAccidentBi ??
        (isCombinedSingleLimit ? parsedLimit.singleLimit : undefined);
      const pdLimit = explicitPd ?? parsedLimit.propertyDamage;

      if (biPerson !== undefined && biPerson < minimums.per_person_bi) {
        violations.push(
          `Bodily injury per-person limit ($${biPerson.toLocaleString()}) is below ${minimums.state} statutory minimum of $${minimums.per_person_bi.toLocaleString()} (${minimums.shorthand}).`,
        );
      }
      if (biAccident !== undefined && biAccident < minimums.per_accident_bi) {
        violations.push(
          `Bodily injury per-accident limit ($${biAccident.toLocaleString()}) is below ${minimums.state} statutory minimum of $${minimums.per_accident_bi.toLocaleString()} (${minimums.shorthand}).`,
        );
      }
      if (pdLimit !== undefined && pdLimit < minimums.property_damage) {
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
      if (pdLimit !== undefined && pdLimit < minimums.property_damage) {
        violations.push(
          `Property damage limit ($${pdLimit.toLocaleString()}) is below ${minimums.state} statutory minimum of $${minimums.property_damage.toLocaleString()} (${minimums.shorthand}).`,
        );
      }
    }
    return covType;
  };

  const visited = new Set<object>();
  const walkNode = (node: unknown, depth: number, inheritedKind = ""): void => {
    if (depth > 8 || node === null || node === undefined) return;
    if (typeof node === "string") {
      const trimmed = node.trim();
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        try {
          walkNode(JSON.parse(trimmed), depth + 1, inheritedKind);
        } catch {
          // Ignore non-JSON string payloads.
        }
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const entry of node) {
        walkNode(entry, depth + 1, inheritedKind);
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
    checkCoverageItem(obj, inheritedKind);

    // Do not recurse into explicitly known non-liability coverage items (e.g. collision/UM),
    // while still recursing into generic action/wrapper objects like `{ type: "modify_coverage", ... }`.
    if (explicitKind && NON_LIABILITY_COVERAGE_KINDS.has(explicitKind)) {
      return;
    }

    const handledKeys = new Set([
      "per_person_limit",
      "per_person",
      "perPersonLimit",
      "perPerson",
      "each_person_limit",
      "each_person",
      "eachPerson",
      "bi_per_person",
      "biPerPerson",
      "per_accident_limit",
      "per_accident",
      "perAccidentLimit",
      "perAccident",
      "per_occurrence_limit",
      "per_occurrence",
      "perOccurrenceLimit",
      "perOccurrence",
      "each_accident_limit",
      "each_accident",
      "eachAccident",
      "bi_per_accident",
      "biPerAccident",
    ]);
    const limitContainerKeys = new Set([
      "limit",
      "limits",
      "new_limit",
      "new_limits",
      "newLimit",
      "newLimits",
      "value",
      "new_value",
      "newValue",
      "to",
      "amount",
    ]);

    for (const [rawKey, val] of Object.entries(obj)) {
      if (val === null || val === undefined) continue;
      if (handledKeys.has(rawKey)) continue;
      if (limitContainerKeys.has(rawKey)) {
        if (typeof val === "object" && !Array.isArray(val)) {
          walkNode(val, depth + 1, explicitKind || inheritedKind);
        }
        continue;
      }
      const normKey = normalizeCoverageKind(rawKey);
      if (BI_SHORTCUT_KEYS.has(normKey) || isBodilyInjuryKind(normKey)) {
        if (typeof val === "string" || typeof val === "number" || Array.isArray(val)) {
          checkCoverageItem({ type: "bodily_injury", limit: val });
        } else {
          walkNode(val, depth + 1, "bodily_injury");
        }
      } else if (PD_SHORTCUT_KEYS.has(normKey) || isPropertyDamageKind(normKey)) {
        if (typeof val === "string" || typeof val === "number" || Array.isArray(val)) {
          checkCoverageItem({ type: "property_damage", limit: val });
        } else {
          walkNode(val, depth + 1, "property_damage");
        }
      } else if (typeof val === "object" || typeof val === "string") {
        walkNode(val, depth + 1, "");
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

export type ComplianceErrorCode =
  | "E_EO_BACKDATING_PROHIBITED"
  | "E_EO_STATE_MINIMUM_VIOLATION"
  | "E_EO_PREMIUM_THRESHOLD_EXCEEDED";

export interface BindComplianceRule {
  rule: "state_minimum_violation" | "premium_threshold" | "backdating";
  error_code: ComplianceErrorCode;
  field: string;
  message: string;
  waivable: boolean;
}

export interface ComplianceEscalationRecord {
  status: string;
  client_id: string;
  policy_id?: string | null;
  reason: string;
}

export type ComplianceCheckKey = "state_minimum" | "premium_threshold" | "backdating";

export interface EvaluateBindComplianceInput {
  policyType?: string | null;
  state?: string | null;
  fallbackState?: string | null;
  coveragesOrChanges?: unknown;
  coverageField?: string;
  premiumAnnual?: number | null;
  effectiveDate?: string | null;
  backdatingFloor?: string;
  clientId?: string | null;
  policyId?: string | null;
  escalationId?: string | null;
  escalation?: ComplianceEscalationRecord | null;
  escalationLookupError?: string | null;
  checkOrder?: ComplianceCheckKey[];
  unwaivableFirst?: boolean;
}

export interface BindComplianceEvaluation {
  allowed: boolean;
  rules: BindComplianceRule[];
  blockingRule?: BindComplianceRule;
  rejectionKind?: "E&O_RULES_TRIGGERED" | "ESCALATION_VERIFICATION_FAILED" | "ESCALATION_NOT_APPROVED";
  rejectionCode?: ComplianceErrorCode;
  rejectionField?: string;
  rejectionMessage?: string;
}

/**
 * Evaluates all three E&O compliance firewall checks (10-state auto statutory
 * minimums, $10k binding authority threshold, and backdating floor) plus
 * scoped manager-escalation approval in one shared policy engine.
 */
export function evaluateBindCompliance(
  input: EvaluateBindComplianceInput,
): BindComplianceEvaluation {
  const order: ComplianceCheckKey[] = input.checkOrder ?? [
    "state_minimum",
    "premium_threshold",
    "backdating",
  ];
  const rules: BindComplianceRule[] = [];

  for (const key of order) {
    if (key === "state_minimum") {
      if (input.policyType === "personal_auto" && input.coveragesOrChanges !== undefined) {
        const primaryState =
          typeof input.state === "string" && input.state.trim() !== "" ? input.state : null;
        let check = validateStateMinimums(primaryState, input.coveragesOrChanges);
        if (
          check.valid &&
          primaryState === null &&
          typeof input.fallbackState === "string" &&
          input.fallbackState.trim() !== ""
        ) {
          check = validateStateMinimums(input.fallbackState, input.coveragesOrChanges);
        }
        if (!check.valid) {
          rules.push({
            rule: check.rule,
            error_code: check.errorCode,
            field: input.coverageField ?? "coverages",
            message: check.message,
            waivable: false,
          });
        }
      }
    } else if (key === "premium_threshold") {
      if (input.premiumAnnual !== undefined && input.premiumAnnual !== null) {
        const check = validateBindingAuthority(input.premiumAnnual);
        if (!check.valid) {
          rules.push({
            rule: check.rule,
            error_code: check.errorCode,
            field: "annual_premium",
            message: check.message,
            waivable: true,
          });
        }
      }
    } else if (key === "backdating") {
      if (input.effectiveDate !== undefined && input.effectiveDate !== null) {
        const check = validateBackdating(input.effectiveDate, input.backdatingFloor);
        if (!check.valid) {
          rules.push({
            rule: check.rule,
            error_code: check.errorCode,
            field: "effective_date",
            message: check.message,
            waivable: true,
          });
        }
      }
    }
  }

  if (rules.length === 0) {
    return { allowed: true, rules };
  }

  // Statutory minimums can never be waived by manager escalation.
  const unwaivable = rules.find((r) => !r.waivable);
  if (unwaivable && (input.unwaivableFirst || rules[0] === unwaivable)) {
    return {
      allowed: false,
      rules,
      blockingRule: unwaivable,
      rejectionKind: "E&O_RULES_TRIGGERED",
      rejectionCode: unwaivable.error_code,
      rejectionField: unwaivable.field,
      rejectionMessage: unwaivable.message,
    };
  }

  const primary = rules[0];
  if (!input.escalationId) {
    return {
      allowed: false,
      rules,
      blockingRule: primary,
      rejectionKind: "E&O_RULES_TRIGGERED",
      rejectionCode: primary.error_code,
      rejectionField: primary.field,
      rejectionMessage: primary.message,
    };
  }

  if (input.escalationLookupError) {
    return {
      allowed: false,
      rules,
      blockingRule: primary,
      rejectionKind: "ESCALATION_VERIFICATION_FAILED",
      rejectionCode: primary.error_code,
      rejectionField: "escalation_id",
      rejectionMessage: input.escalationLookupError,
    };
  }

  const esc = input.escalation;
  const escalationId = String(input.escalationId);
  if (!esc) {
    return {
      allowed: false,
      rules,
      blockingRule: primary,
      rejectionKind: "ESCALATION_NOT_APPROVED",
      rejectionCode: primary.error_code,
      rejectionField: primary.field,
      rejectionMessage: primary.message,
    };
  }

  const statusApproved = esc.status === "approved";
  const clientScopeMatches =
    input.clientId !== undefined && input.clientId !== null && esc.client_id === input.clientId;
  const policyScopeMatches =
    !input.policyId ||
    esc.policy_id === undefined ||
    esc.policy_id === null ||
    esc.policy_id === input.policyId;

  // When the escalation itself fails status/client/policy checks, attribute the failure to
  // the primary rule rather than skipping to a secondary rule whose reason happens not to match.
  if (!statusApproved || !clientScopeMatches || !policyScopeMatches) {
    const reasonMsg = !statusApproved
      ? `Escalation ${escalationId} has status '${esc.status}', but 'approved' is required.`
      : !clientScopeMatches
        ? `Escalation ${escalationId} belongs to client '${esc.client_id}', not '${input.clientId}'.`
        : `Escalation ${escalationId} is scoped to policy '${esc.policy_id}', not '${input.policyId}'.`;
    return {
      allowed: false,
      rules,
      blockingRule: primary,
      rejectionKind: "ESCALATION_NOT_APPROVED",
      rejectionCode: primary.error_code,
      rejectionField: "escalation_id",
      rejectionMessage: reasonMsg,
    };
  }

  const unmetRule = rules.find((r) => !r.waivable || r.rule !== esc.reason);
  if (unmetRule) {
    if (!unmetRule.waivable) {
      return {
        allowed: false,
        rules,
        blockingRule: unmetRule,
        rejectionKind: "E&O_RULES_TRIGGERED",
        rejectionCode: unmetRule.error_code,
        rejectionField: unmetRule.field,
        rejectionMessage: unmetRule.message,
      };
    }
    return {
      allowed: false,
      rules,
      blockingRule: unmetRule,
      rejectionKind: "ESCALATION_NOT_APPROVED",
      rejectionCode: unmetRule.error_code,
      rejectionField: "escalation_id",
      rejectionMessage: `Escalation ${escalationId} has reason '${esc.reason}', but '${unmetRule.rule}' is required.`,
    };
  }

  return { allowed: true, rules };
}

export function eoFirewallError(
  errorCode: ComplianceErrorCode,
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
