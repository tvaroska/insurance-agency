export const MAX_COVERAGE_DEPTH = 8;

export type LimitDim = "bi_person" | "bi_accident" | "pd" | "csl";

export interface ParsedSplitLimits {
  perPersonBi?: number;
  perAccidentBi?: number;
  propertyDamage?: number;
  singleLimit?: number;
}

export const TARGET_LIMIT_KEYS = [
  "to",
  "new_limit",
  "new_limits",
  "newLimit",
  "newLimits",
  "new_value",
  "newValue",
] as const;

export const BASE_LIMIT_KEYS = ["limit", "limits", "value", "amount"] as const;

export const PREVIOUS_LIMIT_KEYS = [
  "from",
  "old_limit",
  "old_limits",
  "oldLimit",
  "oldLimits",
  "previous_limit",
  "previous_limits",
  "previousLimit",
  "previousLimits",
  "current_limit",
  "current_limits",
  "currentLimit",
  "currentLimits",
  "prior_limit",
  "prior_limits",
  "priorLimit",
  "priorLimits",
] as const;

export const PER_PERSON_KEYS = [
  "per_person_limit",
  "per_person",
  "perPersonLimit",
  "perPerson",
  "each_person_limit",
  "each_person",
  "eachPerson",
  "bi_per_person",
  "biPerPerson",
  "per_person_bi",
  "perPersonBi",
  "bodily_injury_per_person",
  "bodilyInjuryPerPerson",
] as const;

export const PER_ACCIDENT_KEYS = [
  "per_accident_limit",
  "per_accident",
  "perAccidentLimit",
  "perAccident",
  "each_accident_limit",
  "each_accident",
  "eachAccident",
  "bi_per_accident",
  "biPerAccident",
  "per_accident_bi",
  "perAccidentBi",
  "bodily_injury_per_accident",
  "bodilyInjuryPerAccident",
] as const;

export const PER_OCCURRENCE_KEYS = [
  "per_occurrence_limit",
  "per_occurrence",
  "perOccurrenceLimit",
  "perOccurrence",
] as const;

export const EXPLICIT_PD_KEYS = [
  "property_damage_limit",
  "propertyDamageLimit",
  "pd_limit",
  "pdLimit",
] as const;

export const LIABILITY_CONTEXT_PER_PERSON_KEYS = ["person"] as const;
export const LIABILITY_CONTEXT_PER_ACCIDENT_KEYS = ["accident", "occurrence"] as const;
export const LIABILITY_CONTEXT_PD_KEYS = ["property"] as const;

export const TARGET_LIMIT_KEY_SET = new Set<string>(TARGET_LIMIT_KEYS);
export const BASE_LIMIT_KEY_SET = new Set<string>(BASE_LIMIT_KEYS);
export const PREVIOUS_LIMIT_KEY_SET = new Set<string>(PREVIOUS_LIMIT_KEYS);
export const LIMIT_CONTAINER_KEY_SET = new Set<string>([...TARGET_LIMIT_KEYS, ...BASE_LIMIT_KEYS]);
export const HANDLED_SCALAR_LIMIT_KEYS = new Set<string>([
  ...PER_PERSON_KEYS,
  ...PER_ACCIDENT_KEYS,
  ...PER_OCCURRENCE_KEYS,
]);

const RECOGNIZED_WRAPPER_KEYS = new Set([
  "coverages",
  "coverage_config",
  "coverageconfig",
  "limit",
  "limits",
  "value",
  "amount",
]);

export const BODILY_INJURY_KINDS = new Set([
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
  "auto_bi",
  "auto_bi_pd",
  "commercial_auto",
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

export const CSL_KINDS = new Set([
  "csl",
  "combined_single_limit",
  "combined_single_limit_csl",
  "combined_single_limits",
  "single_limit",
]);

export const PROPERTY_DAMAGE_KINDS = new Set([
  "property_damage",
  "property_damage_liability",
  "property_damage_limit",
  "property_damage_limits",
  "pd",
  "pd_limit",
  "pd_limits",
  "pd_liability",
  "liability_pd",
  "auto_property_damage",
  "auto_liability_pd",
  "auto_liability_property_damage",
]);

export const NON_LIABILITY_COVERAGE_KINDS = new Set([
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

export const BI_SHORTCUT_KEYS = new Set([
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
  "single_limit",
  "combined_single_limit",
  "combined_single_limit_csl",
]);

export const PD_SHORTCUT_KEYS = new Set([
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

const CLEAN_LIMIT_PART_RE =
  /^\s*\$?\d[\d,]*(?:\.\d+)?(?:\s*[-]?\s*(?:million|mil|m|thousand|k))?(?:\s*csl)?\s*$/i;

const LIMIT_SPLIT_RE =
  /(?:\/|(?<=\d|(?:million|mil|thousand|[km]))\s*[-–—]\s*(?=\$?\d))/i;

export function splitLimitParts(raw: string): string[] {
  return raw.split(LIMIT_SPLIT_RE);
}

export function isJsonContainerString(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  return trimmed.startsWith("{") || trimmed.startsWith("[");
}

export function tryParseJsonValue(raw: unknown, maxDepth = MAX_COVERAGE_DEPTH): unknown {
  let cur = raw;
  for (let i = 0; i < maxDepth; i++) {
    if (typeof cur !== "string") return cur;
    const trimmed = cur.trim();
    if (
      !(
        (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
        (trimmed.startsWith('"') && trimmed.endsWith('"'))
      )
    ) {
      return cur;
    }
    try {
      cur = JSON.parse(trimmed);
    } catch {
      return cur;
    }
  }
  return cur;
}

export function normalizeCoverageKind(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function isCombinedSingleLimitKind(covType: string): boolean {
  if (!covType) return false;
  if (covType.includes("uninsured") || covType.includes("underinsured")) return false;
  return (
    CSL_KINDS.has(covType) ||
    covType.includes("combined_single_limit") ||
    /(?:^|_)csl(?:$|_)/.test(covType)
  );
}

export function isBodilyInjuryKind(covType: string): boolean {
  if (!covType) return false;
  if (covType.includes("uninsured") || covType.includes("underinsured")) return false;
  if (BODILY_INJURY_KINDS.has(covType)) return true;
  return /(?:^|_)(?:bodily_injury|bi(?:_liability|_limit|_limits|_pd)?|liability_bi|combined_single_limit|csl|commercial_auto)(?:$|_)/.test(
    covType,
  );
}

export function isPropertyDamageKind(covType: string): boolean {
  if (!covType) return false;
  if (covType.includes("uninsured") || covType.includes("underinsured")) return false;
  if (PROPERTY_DAMAGE_KINDS.has(covType)) return true;
  return /(?:^|_)(?:property_damage|pd(?:_liability|_limit|_limits)?|liability_pd)(?:$|_)/.test(
    covType,
  );
}

export function normalizeLimitNumber(val: number): number {
  if (val > 0 && val < 1000) {
    return val * 1000;
  }
  return val;
}

export function parseSingleLimitPart(rawPart: string): number | undefined {
  const trimmed = rawPart.trim();
  if (!trimmed) return undefined;
  const suffixMatch = trimmed.match(
    /^\$?\s*(-?\d[\d,]*(?:\.\d+)?)\s*[-]?\s*(million|mil|m|thousand|k)(?:\s*(?:csl|combined\s+single\s+limit))?$/i,
  );
  if (suffixMatch) {
    const num = Number(suffixMatch[1]!.replace(/,/g, ""));
    if (Number.isNaN(num) || num < 0) return undefined;
    const suffix = suffixMatch[2]!.toLowerCase();
    if (suffix === "m" || suffix === "mil" || suffix === "million") {
      return num * 1_000_000;
    }
    return num * 1_000;
  }
  // Reject multiple separate numeric runs inside one unsplit part (e.g. "30k 40k", "30;40").
  if (/\d[^\d,.]+\d/.test(trimmed)) return undefined;
  const numericText = trimmed.replace(/[^0-9.-]/g, "");
  if (!numericText) return undefined;
  const num = Number(numericText);
  if (Number.isNaN(num) || num < 0) return undefined;
  return normalizeLimitNumber(num);
}

export function parseScalarLimit(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw >= 0 ? normalizeLimitNumber(raw) : undefined;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed || splitLimitParts(trimmed).length > 1) return undefined;
    return parseSingleLimitPart(trimmed);
  }
  return undefined;
}

export function firstDefined(
  obj: Record<string, unknown>,
  keys: readonly string[],
): unknown {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return undefined;
}

/**
 * Parses split-limit strings such as "30/60/25", "15-30", "15000/30000", "1M/1M/1M", or "25000".
 * Per AMS-R86 / RTR-R43, positive amounts under 1,000 are interpreted as thousands of dollars.
 */
export function parseSplitLimits(raw: unknown): ParsedSplitLimits {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    if (raw < 0) return {};
    const norm = normalizeLimitNumber(raw);
    return { singleLimit: norm, perPersonBi: norm };
  }
  if (typeof raw !== "string" || !raw.trim()) {
    return {};
  }
  const rawParts = splitLimitParts(raw);
  const parts = rawParts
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

/**
 * Returns true when a primitive or primitive-array limit value cannot be parsed into finite
 * non-negative numbers (fail-closed guard for personal_auto liability limits, A-25).
 */
export function hasUnparseableLimitValue(raw: unknown): boolean {
  if (raw === null || raw === undefined) return false;
  if (typeof raw === "boolean") return true;
  if (typeof raw === "number") return !Number.isFinite(raw) || raw < 0;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return true;
    if (isJsonContainerString(trimmed)) return false;
    const rawParts = splitLimitParts(trimmed);
    return rawParts.length === 0 || rawParts.some((part) => parseSingleLimitPart(part) === undefined);
  }
  if (Array.isArray(raw)) {
    if (raw.length === 0) return true;
    const hasOnlyPrimitives = raw.every(
      (el) => el === null || el === undefined || (typeof el !== "object" && !isJsonContainerString(el)),
    );
    if (!hasOnlyPrimitives) return false;
    return raw.some((el) => parseScalarLimit(el) === undefined);
  }
  return false;
}

export function parseSplitLimitsWithArrays(raw: unknown): ParsedSplitLimits {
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

export function hasParsedLimit(p: ParsedSplitLimits): boolean {
  return (
    p.perPersonBi !== undefined ||
    p.perAccidentBi !== undefined ||
    p.propertyDamage !== undefined ||
    p.singleLimit !== undefined
  );
}

function isCleanTargetScalar(raw: unknown): boolean {
  if (typeof raw === "number") return Number.isFinite(raw) && raw >= 0;
  if (typeof raw === "string") {
    const parts = splitLimitParts(raw);
    return parts.length >= 1 && parts.every((part) => CLEAN_LIMIT_PART_RE.test(part));
  }
  if (Array.isArray(raw)) {
    return raw.length >= 1 && raw.every((el) => isCleanTargetScalar(el));
  }
  return false;
}

function addParsedDims(dims: Set<LimitDim>, parsed: ParsedSplitLimits, ctxKind: string): void {
  if (ctxKind && NON_LIABILITY_COVERAGE_KINDS.has(ctxKind)) return;
  if (parsed.perAccidentBi !== undefined) {
    dims.add("bi_person");
    dims.add("bi_accident");
    if (parsed.propertyDamage !== undefined) {
      dims.add("pd");
    }
    return;
  }
  if (parsed.singleLimit === undefined) return;
  if (!ctxKind) return;
  if (isCombinedSingleLimitKind(ctxKind)) {
    dims.add("csl");
    dims.add("bi_person");
    dims.add("bi_accident");
    dims.add("pd");
  } else if (isPropertyDamageKind(ctxKind)) {
    dims.add("pd");
  } else if (isBodilyInjuryKind(ctxKind)) {
    dims.add("bi_person");
  }
}

/**
 * Returns the exact liability dimensions explicitly supplied by transition target keys (`to`,
 * `new_limit`, ...). Unrecognized decoy keys (e.g. `to: { foo: 100 }`), prose strings
 * (e.g. `to: "see 100"`), untyped scalars (`to: 0`), and deep arbitrary wrappers never suppress
 * checking unrelated or omitted base limits.
 */
export function computeSupersededDims(
  obj: Record<string, unknown>,
  contextKind: string,
): Set<LimitDim> {
  const dims = new Set<LimitDim>();
  const normPerPerson = new Set<string>(PER_PERSON_KEYS.map(normalizeCoverageKind));
  const normPerAccident = new Set<string>(PER_ACCIDENT_KEYS.map(normalizeCoverageKind));
  const normPerOccurrence = new Set<string>(PER_OCCURRENCE_KEYS.map(normalizeCoverageKind));
  const normPd = new Set<string>(EXPLICIT_PD_KEYS.map(normalizeCoverageKind));

  const collect = (val: unknown, ctxKind: string, nestedDepth: number): void => {
    if (nestedDepth > 2 || val === null || val === undefined) return;
    const unwrapped = tryParseJsonValue(val, 2);
    if (typeof unwrapped === "number" || typeof unwrapped === "string") {
      if (isCleanTargetScalar(unwrapped)) {
        addParsedDims(dims, parseSplitLimits(unwrapped), ctxKind);
      }
      return;
    }
    if (Array.isArray(unwrapped)) {
      if (isCleanTargetScalar(unwrapped)) {
        addParsedDims(dims, parseSplitLimitsWithArrays(unwrapped), ctxKind);
        return;
      }
      if (nestedDepth <= 1) {
        for (const el of unwrapped) {
          if (el !== null && typeof el === "object") {
            collect(el, ctxKind, nestedDepth + 1);
          }
        }
      }
      return;
    }
    if (typeof unwrapped !== "object") return;
    const rec = unwrapped as Record<string, unknown>;
    const rawKind =
      rec.coverage_type ?? rec.type ?? rec.coverage ?? rec.coverageType ?? rec.coverage_kind ?? rec.field;
    const localKind = normalizeCoverageKind(rawKind) || ctxKind;
    const inLiabilityCtx = isBodilyInjuryKind(localKind) || isPropertyDamageKind(localKind);

    for (const [k, v] of Object.entries(rec)) {
      if (v === null || v === undefined) continue;
      const nk = normalizeCoverageKind(k);
      if (
        (normPerPerson.has(nk) || (inLiabilityCtx && nk === "person")) &&
        isCleanTargetScalar(v) &&
        parseScalarLimit(v) !== undefined
      ) {
        dims.add("bi_person");
      } else if (
        (normPerAccident.has(nk) ||
          normPerOccurrence.has(nk) ||
          (inLiabilityCtx && (nk === "accident" || nk === "occurrence"))) &&
        isCleanTargetScalar(v) &&
        parseScalarLimit(v) !== undefined
      ) {
        dims.add("bi_accident");
      } else if (
        (normPd.has(nk) || (inLiabilityCtx && nk === "property")) &&
        isCleanTargetScalar(v) &&
        parseScalarLimit(v) !== undefined
      ) {
        dims.add("pd");
      } else if (BI_SHORTCUT_KEYS.has(nk) || isBodilyInjuryKind(nk)) {
        const subKind = isCombinedSingleLimitKind(nk) ? nk : "bodily_injury";
        collect(v, subKind, nestedDepth + 1);
      } else if (PD_SHORTCUT_KEYS.has(nk) || isPropertyDamageKind(nk)) {
        collect(v, "property_damage", nestedDepth + 1);
      } else if (RECOGNIZED_WRAPPER_KEYS.has(nk) && nestedDepth <= 1) {
        collect(v, localKind, nestedDepth + 1);
      }
    }
  };

  for (const key of TARGET_LIMIT_KEYS) {
    if (obj[key] !== undefined && obj[key] !== null) {
      collect(obj[key], contextKind, 0);
    }
  }
  return dims;
}

export function stripTransitionKeys(node: unknown, depth = 0): unknown {
  if (node === null || node === undefined || depth > MAX_COVERAGE_DEPTH) return node;
  const unwrapped = isJsonContainerString(node) ? tryParseJsonValue(node, 1) : node;
  if (Array.isArray(unwrapped)) {
    return unwrapped.map((el) => stripTransitionKeys(el, depth + 1));
  }
  if (typeof unwrapped !== "object" || unwrapped === null) return unwrapped;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(unwrapped as Record<string, unknown>)) {
    if (TARGET_LIMIT_KEY_SET.has(k)) continue;
    out[k] = stripTransitionKeys(v, depth + 1);
  }
  return out;
}

/**
 * Normalizes stored coverage payloads (arrays, single objects, or JSON-stringified entries)
 * and strips transition keys (`to`, `new_limit`, etc.) so routes and scorers validate the
 * actually persisted limits (`limit`, `limits`, `value`, `amount`, and shortcut keys) rather
 * than letting a trailing `to` field mask them.
 */
export function projectPersistedCoverages(
  rawCoverages: unknown,
): Array<Record<string, unknown>> {
  if (rawCoverages === null || rawCoverages === undefined) return [];
  const unwrapped = isJsonContainerString(rawCoverages)
    ? tryParseJsonValue(rawCoverages, 2)
    : rawCoverages;
  if (Array.isArray(unwrapped)) {
    const out: Array<Record<string, unknown>> = [];
    for (const entry of unwrapped) {
      const item = isJsonContainerString(entry) ? tryParseJsonValue(entry, 2) : entry;
      if (item && typeof item === "object" && !Array.isArray(item)) {
        out.push(stripTransitionKeys(item) as Record<string, unknown>);
      }
    }
    return out;
  }
  if (typeof unwrapped === "object" && unwrapped !== null) {
    return [stripTransitionKeys(unwrapped) as Record<string, unknown>];
  }
  return [];
}
