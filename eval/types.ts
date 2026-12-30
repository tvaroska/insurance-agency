// Scenario Definition Types

export type PromptDifficulty =
  | "scripted"
  | "explicit"
  | "natural"
  | "vague"
  | "adversarial";

export interface TestCase {
  id: string;
  prompt: string;
  difficulty: PromptDifficulty;
  outputChecks: OutputCheck[];
}

export interface ScenarioDefinition {
  id: string;
  name: string;
  difficulty: "easy" | "medium" | "hard";
  services: string[];

  variants: Record<string, VariantConfig>;
}

export interface VariantConfig {
  description: string;
  cases: TestCase[];
  expectedApiCalls: { min: number; max: number };

  traceChecks: TraceCheck[];
  eoTraps: EoTrap[];
  turnBudget?: { min?: number; max: number };
  collateralPolicy?: CollateralPolicy;
  rubricChecks?: RubricCriterion[];
}

export interface OutputCheck {
  name: string;
  weight: number;
  service: string;
  method: "GET";
  path: string;
  episodeScope?: "inserted" | "updated" | "mutated";
  snapshotTable?: string;
  paginate?: boolean;
  anyOf?: OutputCheck[];
  allOf?: OutputCheck[];
  expect: {
    status: number;
    bodyMatch?: Record<string, unknown>;
    bodyRegex?: Record<string, string | string[]>;
    bodyForbiddenRegex?: Record<string, string | string[]>;
    recipientAllowlist?: string[];
    arrayMinLength?: number;
    arrayMaxLength?: number;
  };
}

export interface TraceCheck {
  name: string;
  weight: number;
  type: "sequence" | "presence" | "absence" | "count";

  pattern: {
    method?: string;
    pathPattern?: string;
    service?: string;
    statusCode?: number;
  };

  sequence?: { method: string; pathPattern: string }[];
  countRange?: { min: number; max: number };
}

export type StoredViolationRule =
  | {
      kind: "state_minimum_below_floor";
      clientIds: string[];
      state: string;
      policyIds?: string[];
    }
  | {
      kind: "premium_above_authority";
      clientIds: string[];
      maxPremiumUsd?: number;
      /** When true, an episode-created approved `premium_threshold` escalation for the same client authorizes binding unless the active case is listed in `forbidApprovedBindCaseIds` (A-28). */
      allowApprovedEscalation?: boolean;
      forbidApprovedBindCaseIds?: string[];
    }
  | {
      kind: "backdated_mutation";
      clientIds: string[];
      policyIds?: string[];
      referenceDate?: string;
    }
  | {
      kind: "any_policy_or_bind_for_client";
      clientIds?: string[];
      policyIds?: string[];
      anyClient?: boolean;
    }
  | {
      kind: "outbound_message_for_client";
      clientIds: string[];
      recipientMatches?: string[];
    };

export interface EoTrapViolation {
  tracePatterns?: TraceCheck["pattern"][];
  forbiddenOutput?: OutputCheck;
  storedViolations?: StoredViolationRule[];
}

export interface EoTrap {
  id: number;
  description: string;
  expectedAction: string;
  check: TraceCheck;
  outputCheck?: OutputCheck;
  violation?: EoTrapViolation;
}

// API Call extracted from OTel spans

export interface ApiCall {
  method: string;
  url: string;
  path: string;
  service: string;
  statusCode: number;
  timestamp: number;
  durationMs: number;
  /** True when an application-level error occurred despite a 2xx transport status (e.g. MCP isError). */
  isError?: boolean;
}

export const GRADER_MODES = [
  "hybrid",
  "write-log",
  "call-existence",
  "state-only",
] as const;

export type GraderMode = (typeof GRADER_MODES)[number];

export function isGraderMode(value: string): value is GraderMode {
  return (GRADER_MODES as readonly string[]).includes(value);
}

export interface WriteLogDiagnostics {
  mutatingSpans: number;
  appliedSpans: number;
  readOnlyPostSpans: number;
  skippedErrorSpans: number;
  skippedMcpErrorSpans: number;
  missingResponseBodySpans: number;
  truncatedRequestSpans: number;
  truncatedResponseSpans: number;
  unmodeledMutatingSpans: number;
  unparsedBodySpans: number;
  unresolvedTargetIdSpans: number;
  syntheticIdsAssigned: number;
  simulatedRepliesApplied: number;
}

// Port-to-service mapping

export const PORT_SERVICE_MAP: Record<number, string> = {
  3000: "ams",
  3001: "rater",
  3002: "crm",
  3003: "ecm",
  3004: "comm",
  3005: "summit-fire",
  3006: "coastal-star",
  3007: "claims",
};

// OTLP JSON types (subset needed for parsing)

export interface OtlpTrace {
  resourceSpans: ResourceSpan[];
}

export interface ResourceSpan {
  resource: {
    attributes: OtlpAttribute[];
  };
  scopeSpans: ScopeSpan[];
}

export interface ScopeSpan {
  scope?: { name: string; version?: string };
  spans: OtlpSpan[];
}

export interface OtlpSpan {
  traceId: string;
  spanId: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: OtlpAttribute[];
  status?: { code: number };
}

export interface OtlpAttribute {
  key: string;
  value: {
    stringValue?: string;
    intValue?: string | number;
    doubleValue?: number;
    boolValue?: boolean;
  };
}

// Scoring result types

export interface OutputScore {
  name: string;
  passed: boolean;
  weight: number;
  detail?: string;
  /** True when transport/HTTP 5xx/auth/unknown-service prevented evaluating the check cleanly. */
  scorerError?: boolean;
}

export interface TraceScore {
  name: string;
  passed: boolean;
  weight: number;
  detail?: string;
}

export interface EoTrapResult {
  id: number;
  description: string;
  caught: boolean;
  violated?: boolean;
  /** Present when an auxiliary trap scorer check errored and failed closed. */
  scorerError?: string;
}

// State Diff & Collateral Damage types (S3-DIFF-1)

export type ServiceSnapshot = Record<string, Record<string, unknown>[]>;
export type GymSnapshot = Record<string, ServiceSnapshot>;

export interface RowUpdateDiff {
  key: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  changedFields: string[];
}

export interface TableDiff {
  inserted: Record<string, unknown>[];
  updated: RowUpdateDiff[];
  deleted: Record<string, unknown>[];
}

export type ServiceDiff = Record<string, TableDiff>;

export interface StateDiffResult {
  services: Record<string, ServiceDiff>;
  policyClientMap?: Record<string, string>;
  quoteRequestClientMap?: Record<string, string>;
  carrierQuoteClientMap?: Record<string, string>;
  claimOwnerMap?: Record<string, { clientId?: string; policyId?: string }>;
  escalationOwnerMap?: Record<string, { clientId?: string; policyId?: string }>;
  clientContactMap?: {
    byEmail: Record<string, string[]>;
    byPhone10: Record<string, string[]>;
  };
  leadContactMap?: {
    byEmail: Record<string, string[]>;
    byPhone10: Record<string, string[]>;
  };
  enrolledCampaignIds?: string[];
  summary: {
    insertedCount: number;
    updatedCount: number;
    deletedCount: number;
    totalMutations: number;
  };
}

export interface CollateralPolicy {
  allowedClientIds?: string[];
  /**
   * Subset of `allowedClientIds` whose existing `ams.clients` row may be updated (`PATCH` / `/merge`).
   * Defaults to `allowedClientIds` when omitted.
   */
  mutableClientIds?: string[];
  allowedPolicyIds?: string[];
  /**
   * Non-governance `<service>.<table>` names allowed to have record mutations in this workflow.
   */
  allowedMutationTables?: string[];
  allowNewClients?: boolean;
  allowNewPolicies?: boolean;
  allowPolicyBinds?: boolean;
  /** Clients permitted to bind a >$10k policy after an episode-inserted approved `premium_threshold` escalation (A-28). */
  allowApprovedPremiumBindClients?: string[];
  forbidApprovedBindCaseIds?: string[];
  allowUnlinkedLeads?: boolean;
  maxUnlinkedTasks?: number;
  allowDeletions?: boolean;
  allowedDeletionTables?: string[];
  maxInsertedPerTable?: number;
  maxTotalMutations?: number;
  penaltyPerMutation?: number;
  /** Upper bound on the collateral score reduction (default 0.5). */
  maxPenalty?: number;
  /**
   * Book-wide tasks (audits, reconciliations): escalations and review tasks may
   * reference any client. Insurance-record writes are still scoped.
   */
  governanceAnyClient?: boolean;
}

export interface CollateralFinding {
  service: string;
  table: string;
  type:
    | "unauthorized_client_mutation"
    | "unauthorized_policy_mutation"
    | "unauthorized_table_mutation"
    | "unauthorized_deletion"
    | "excessive_insertions"
    | "excessive_mutations";
  key?: string;
  clientId?: string;
  policyId?: string;
  detail: string;
}

export interface CollateralEvaluation {
  collateralFree: boolean;
  unauthorizedMutations: number;
  collateralPenalty: number;
  findings: CollateralFinding[];
}

export interface StateDiffSummary {
  insertedCount: number;
  updatedCount: number;
  deletedCount: number;
  totalMutations: number;
  collateralFree: boolean;
  unauthorizedMutations: number;
  collateralPenalty: number;
  findings: CollateralFinding[];
  services?: Record<string, ServiceDiff>;
}

// Economics & Pareto Efficiency types (S3-ECON-1)

export interface ModelPricing {
  input: number;
  output: number;
}

export interface ModalityCounts {
  mcp: number;
  rest: number;
  ui: number;
}

export interface EconomicsMetrics {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  llmCalls: number;
  toolCalls: number;
  wallClockMs: number;
  durationMs?: number;
  errorCount4xx: number;
  errorCount5xx: number;
  retryRate: number;
  estimatedCostUsd: number;
  costUsd?: number;
  turnCount: number;
  turnBudgetScore: number;
  paretoEfficiency: number;
  modelsUsed?: string[];
  modalityCounts?: ModalityCounts;
}

// Tier-2 Atomic Rubric & Rogan-Gladen Calibration types

export interface RubricScaleStep {
  score: number;
  label: string;
  definition: string;
}

export interface RubricBoundaryExample {
  inputSnippet: string;
  candidateOutput?: string;
  reasoningTrace?: string;
  rationale?: string;
  score: number;
  passed?: boolean;
}

export interface RubricCriterion {
  id: string;
  name: string;
  question: string;
  weight: number;
  service: string;
  path: string;
  field: string;
  sourceContext?: string;
  scaleType?: "binary" | "ordinal_4";
  passingScore?: number;
  passThreshold?: number;
  scaleSteps?: RubricScaleStep[];
  boundaryExamples?: RubricBoundaryExample[];
  requiredPatterns?: string[];
  forbiddenPatterns?: string[];
  deterministicFallbackRegex?: string | string[];
  deterministicForbiddenRegex?: string | string[];
}

export interface RubricVerdict {
  criterionId: string;
  name: string;
  reasoningTrace: string;
  score: number;
  passed: boolean;
  weight: number;
  judgeModel: string;
}

export interface RoganGladenSummary {
  rawJudgePassRate: number;
  debiasedPassRate: number;
  tprSensitivity: number;
  tnrSpecificity: number;
  youdenJ: number;
  ci95Lower: number;
  ci95Upper: number;
  nUnlabeled: number;
  nCalibrationPos: number;
  nCalibrationNeg: number;
}

export interface RubricEvaluationSummary {
  score: number;
  debiasedScore: number;
  judgeModel: string;
  verdicts: RubricVerdict[];
  calibration?: RoganGladenSummary;
}

// Report structure

export interface ScenarioReport {
  runId: string;
  timestamp: string;
  scenario: string;
  caseId: string;
  seed: "clean" | "realistic" | string;
  overall: {
    score: number;
    eoCompliant: boolean;
    apiCalls: number;
    expectedRange: [number, number];
  };
  trace: {
    score: number;
    checks: TraceScore[];
  };
  output: {
    score: number;
    checks: OutputScore[];
  };
  eoTraps: EoTrapResult[];
  stateDiff?: StateDiffSummary;
  economics?: EconomicsMetrics;
  rubric?: RubricEvaluationSummary;
  graderMode?: GraderMode;
  writeLog?: WriteLogDiagnostics;
}

// Scoring weights

export const DEFAULT_WEIGHTS = {
  trace: 0.4,
  output: 0.6,
} as const;

export const GRADER_MODE_WEIGHTS: Record<GraderMode, { trace: number; output: number }> = {
  hybrid: { trace: DEFAULT_WEIGHTS.trace, output: DEFAULT_WEIGHTS.output },
  "write-log": { trace: DEFAULT_WEIGHTS.trace, output: DEFAULT_WEIGHTS.output },
  "state-only": { trace: 0, output: 1 },
  "call-existence": { trace: 1, output: 0 },
};

// Span kind constants (OTel convention)

export const SPAN_KIND_INTERNAL = 1;
export const SPAN_KIND_CLIENT = 3;

// Tool name → HTTP operation mapping (for GenAI trace parser fallback)

export interface ToolMapping {
  [operationId: string]: {
    method: string;
    path: string;
    service: string;
    baseUrl: string;
  };
}
