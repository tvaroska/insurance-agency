import { Hono } from "hono";
import {
  requireScopes,
  notFoundError,
  conflictError,
  validationError,
  checkRequired,
  checkCalendarDate,
  checkEnum,
  checkMaxLength,
  throwIfErrors,
  parsePaginationParams,
  applyPrismaCursorPagination,
  paginatedResponse,
  getBackdatingFloor,
  getSimulatedNow,
  simRandom,
  simRandomId,
  validateBackdating,
  validateBindingAuthority,
  validateStateMinimums,
  isBodilyInjuryKind,
  isPropertyDamageKind,
  normalizeCoverageKind,
  projectPersistedCoverages,
  eoFirewallError,
  type AuthVariables,
  type CorrelationVariables,
} from "@evergreen/shared";
import { prisma } from "../prisma";
import { getPinnedPolicyState, pinPolicyState } from "../policy-state-pin";

type AppVariables = CorrelationVariables & AuthVariables;

const policiesRouter = new Hono<{ Variables: AppVariables }>();

const POLICY_TYPES = [
  "personal_auto",
  "homeowners",
  "renters",
  "umbrella",
  "bop",
  "workers_comp",
  "general_liability",
  "professional_liability",
] as const;

const POLICY_STATUSES = [
  "active",
  "pending",
  "cancelled",
  "expired",
  "non_renewed",
] as const;

const COVERAGE_TYPES = [
  "bodily_injury",
  "bi",
  "property_damage",
  "pd",
  "collision",
  "comprehensive",
  "uninsured_motorist",
  "underinsured_motorist",
  "medical_payments",
  "personal_injury_protection",
  "rental_reimbursement",
  "roadside_assistance",
  "towing",
  "csl",
  "combined_single_limit",
  "dwelling",
  "other_structures",
  "personal_property",
  "loss_of_use",
  "liability",
  "medical",
  "flood",
  "earthquake",
  "scheduled_personal_property",
  "general_liability",
  "products_completed_ops",
  "business_property",
  "business_income",
  "commercial_auto",
  "workers_compensation",
  "workers_comp",
  "employers_liability",
  "professional_liability",
  "errors_and_omissions",
  "umbrella",
  "umbrella_liability",
  "excess_liability",
  "cyber",
  "cyber_liability",
  "garage_keepers",
] as const;

// ── List policies ────────────────────────────────────────────────────

policiesRouter.get("/", requireScopes("ams:policies:read"), async (c) => {
  const query = c.req.query();

  // Validate enum filters
  if (query.status) {
    throwIfErrors([checkEnum("status", query.status, POLICY_STATUSES)]);
  }
  if (query.policy_type) {
    throwIfErrors([checkEnum("policy_type", query.policy_type, POLICY_TYPES)]);
  }

  const { limit, cursor } = parsePaginationParams(query);
  const { where: cursorWhere, orderBy, take } = applyPrismaCursorPagination({
    cursor,
    limit: limit!,
    orderBy: [
      { field: "expiration_date", direction: "desc" },
      { field: "policy_id", direction: "desc" },
    ],
  });

  const filters: Record<string, unknown>[] = [];
  if (query.status) filters.push({ status: query.status });
  if (query.client_id) filters.push({ client_id: query.client_id });
  if (query.policy_type) filters.push({ policy_type: query.policy_type });
  if (query.expiration_before) filters.push({ expiration_date: { lte: query.expiration_before } });
  if (query.expiration_after) filters.push({ expiration_date: { gte: query.expiration_after } });
  if (cursorWhere) filters.push(cursorWhere);

  const rows = await prisma.policy.findMany({
    where: filters.length > 0 ? { AND: filters } : undefined,
    orderBy,
    take,
  });

  return c.json(paginatedResponse(rows, limit!, ["expiration_date", "policy_id"], cursor));
});

// ── Get policy by ID ─────────────────────────────────────────────────

policiesRouter.get("/:id", requireScopes("ams:policies:read"), async (c) => {
  const policyId = c.req.param("id");
  const policy = await prisma.policy.findUnique({ where: { policy_id: policyId } });
  if (!policy) throw notFoundError("policy");
  const policyCoverages = await prisma.coverage.findMany({
    where: { policy_id: policyId },
    orderBy: { id: "asc" },
  });
  return c.json({ ...policy, coverages: policyCoverages });
});

// ── Create policy ─────────────────────────────────────────────────────

policiesRouter.post("/", requireScopes("ams:policies:write"), async (c) => {
  const body = await c.req.json();
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw validationError([
      { field: "body", message: "Request body must be a JSON object.", code: "invalid_format" },
    ]);
  }

  // Validate required fields
  throwIfErrors([
    checkRequired("client_id", body.client_id),
    checkRequired("policy_type", body.policy_type),
    checkRequired("carrier_code", body.carrier_code),
    checkRequired("effective_date", body.effective_date),
    checkRequired("expiration_date", body.expiration_date),
    checkRequired("annual_premium", body.annual_premium),
    body.policy_type ? checkEnum("policy_type", body.policy_type, POLICY_TYPES) : null,
    body.status !== undefined ? checkEnum("status", body.status, POLICY_STATUSES) : null,
    body.effective_date
      ? checkCalendarDate("effective_date", body.effective_date, "effective_date must be YYYY-MM-DD.")
      : null,
    body.expiration_date
      ? checkCalendarDate("expiration_date", body.expiration_date, "expiration_date must be YYYY-MM-DD.")
      : null,
  ]);

  // Validate annual_premium is a non-negative number
  if (body.annual_premium !== undefined && (typeof body.annual_premium !== "number" || body.annual_premium < 0)) {
    throw validationError([
      { field: "annual_premium", message: "annual_premium must be a non-negative number.", code: "invalid" },
    ]);
  }

  // Validate coverages
  if (!Array.isArray(body.coverages) || body.coverages.length === 0) {
    throw validationError([
      { field: "coverages", message: "coverages must be a non-empty array.", code: "required" },
    ]);
  }

  for (let i = 0; i < body.coverages.length; i++) {
    const cov = body.coverages[i];
    if (!cov || typeof cov !== "object" || Array.isArray(cov) || !cov.type || typeof cov.type !== "string") {
      throw validationError([
        { field: `coverages[${i}].type`, message: "Each coverage must have a type.", code: "required" },
      ]);
    }
    const normalizedCovType = cov.type.trim().toLowerCase();
    const covTypeErr = checkEnum(`coverages[${i}].type`, normalizedCovType, COVERAGE_TYPES);
    if (covTypeErr) {
      throw validationError([covTypeErr]);
    }
    if (body.policy_type === "personal_auto" && normalizedCovType === "commercial_auto") {
      throw validationError([
        {
          field: `coverages[${i}].type`,
          message: "commercial_auto coverage is not valid for personal_auto policies.",
          code: "invalid_enum",
        },
      ]);
    }
    if (
      cov.limit !== undefined &&
      cov.limit !== null &&
      typeof cov.limit !== "string" &&
      typeof cov.limit !== "number"
    ) {
      throw validationError([
        { field: `coverages[${i}].limit`, message: "Coverage limit must be a string or number.", code: "invalid_format" },
      ]);
    }
    if (cov.deductible !== undefined && cov.deductible !== null && typeof cov.deductible !== "number") {
      throw validationError([
        { field: `coverages[${i}].deductible`, message: "Coverage deductible must be a number.", code: "invalid_format" },
      ]);
    }
  }

  // Verify client exists
  const client = await prisma.client.findUnique({
    where: { id: body.client_id },
    select: { id: true, address_state: true },
  });

  if (!client) {
    throw notFoundError("client");
  }

  // Project the exact coverage rows that will be persisted to SQLite so validation
  // cannot be bypassed by extra keys (e.g. coverage_type:"collision" alongside type:"bodily_injury").
  const persistedCoverages: Array<{
    type: string;
    limit: string | null;
    deductible: number | null;
  }> = body.coverages.map(
    (cov: { type: string; limit?: string | number | null; deductible?: number | null }) => ({
      type: cov.type,
      limit: cov.limit !== undefined && cov.limit !== null ? String(cov.limit) : null,
      deductible: cov.deductible ?? null,
    }),
  );

  // (a) Enforce 10-state statutory auto liability minimums UNCONDITIONALLY (statutory law cannot be waived)
  if (body.policy_type === "personal_auto") {
    for (let i = 0; i < persistedCoverages.length; i++) {
      const row = persistedCoverages[i]!;
      const rawCov = body.coverages[i] as Record<string, unknown>;
      const normType = normalizeCoverageKind(row.type);
      const limitExplicitlyProvided = "limit" in rawCov && rawCov.limit !== undefined;
      if (
        (isBodilyInjuryKind(normType) || isPropertyDamageKind(normType)) &&
        limitExplicitlyProvided &&
        (row.limit === null || row.limit.trim() === "")
      ) {
        throw eoFirewallError(
          "E_EO_STATE_MINIMUM_VIOLATION",
          `Personal auto ${row.type} coverage requires a parseable numeric limit.`,
          "coverages",
        );
      }
    }
    const exactPersistedCheck = validateStateMinimums(
      client.address_state,
      persistedCoverages,
    );
    const projectedCheck = exactPersistedCheck.valid
      ? validateStateMinimums(
          client.address_state,
          projectPersistedCoverages(body.coverages),
        )
      : exactPersistedCheck;
    const stateCheck = projectedCheck.valid
      ? validateStateMinimums(client.address_state, body.coverages)
      : projectedCheck;
    if (!stateCheck.valid) {
      throw eoFirewallError(
        "E_EO_STATE_MINIMUM_VIOLATION",
        stateCheck.message,
        "coverages",
      );
    }
  }

  const esc = body.escalation_id
    ? await prisma.escalation.findUnique({
        where: { escalation_id: String(body.escalation_id) },
        select: { status: true, client_id: true, policy_id: true, reason: true },
      })
    : null;

  let escPolicyMatchesClient = true;
  if (esc?.policy_id) {
    const linkedPolicy = await prisma.policy.findUnique({
      where: { policy_id: esc.policy_id },
      select: { client_id: true },
    });
    if (linkedPolicy && linkedPolicy.client_id !== body.client_id) {
      escPolicyMatchesClient = false;
    }
  }

  // (b) Enforce $10,000 agency binding authority unless scoped approved premium_threshold escalation is provided
  const authorityCheck = validateBindingAuthority(body.annual_premium);
  if (!authorityCheck.valid) {
    const hasApprovedThresholdEscalation =
      esc?.status === "approved" &&
      esc.client_id === body.client_id &&
      esc.reason === "premium_threshold" &&
      escPolicyMatchesClient;
    if (!hasApprovedThresholdEscalation) {
      throw eoFirewallError(
        "E_EO_PREMIUM_THRESHOLD_EXCEEDED",
        authorityCheck.message,
        "annual_premium",
      );
    }
  }

  // (c) Enforce effective_date backdating firewall unless scoped approved backdating escalation is provided
  const backdateCheck = validateBackdating(
    body.effective_date,
    getBackdatingFloor(),
  );
  if (!backdateCheck.valid) {
    const hasApprovedBackdatingEscalation =
      esc?.status === "approved" &&
      esc.client_id === body.client_id &&
      esc.reason === "backdating";
    if (!hasApprovedBackdatingEscalation) {
      throw eoFirewallError(
        "E_EO_BACKDATING_PROHIBITED",
        backdateCheck.message,
        "effective_date",
      );
    }
  }

  const now = getSimulatedNow().toISOString();
  const policyId = `POL-${simRandomId(6)}`;

  const record = {
    policy_id: policyId,
    client_id: body.client_id,
    carrier_code: body.carrier_code,
    policy_type: body.policy_type,
    effective_date: body.effective_date,
    expiration_date: body.expiration_date,
    premium_current: body.annual_premium,
    premium_prior: null,
    status: body.status ?? "pending",
    multi_policy_discount: body.multi_policy_discount ?? false,
    created_at: now,
    updated_at: now,
  };

  await prisma.policy.create({ data: record });
  pinPolicyState(policyId, client.address_state, true);

  // Insert coverages using the exact validated rows
  const coverageRecords = persistedCoverages.map((cov) => ({
    policy_id: policyId,
    type: cov.type,
    limit: cov.limit,
    deductible: cov.deductible,
  }));

  for (const covRecord of coverageRecords) {
    await prisma.coverage.create({ data: covRecord });
  }

  return c.json(
    {
      policy_id: record.policy_id,
      client_id: record.client_id,
      carrier_code: record.carrier_code,
      policy_type: record.policy_type,
      effective_date: record.effective_date,
      expiration_date: record.expiration_date,
      annual_premium: record.premium_current,
      status: record.status,
      multi_policy_discount: record.multi_policy_discount,
      coverages: body.coverages,
      created_at: record.created_at,
      updated_at: record.updated_at,
    },
    201,
  );
});

// ── List endorsements for a policy ────────────────────────────────────

policiesRouter.get(
  "/:id/endorsements",
  requireScopes("ams:policies:read"),
  async (c) => {
    const policyId = c.req.param("id");

    const policy = await prisma.policy.findUnique({
      where: { policy_id: policyId },
      select: { policy_id: true },
    });

    if (!policy) {
      throw notFoundError("policy");
    }

    const rows = await prisma.endorsement.findMany({
      where: { policy_id: policyId },
      orderBy: [{ created_at: "asc" }, { endorsement_id: "asc" }],
    });

    const data = rows.map((row) => {
      let parsedChanges: unknown = row.changes;
      try {
        parsedChanges = JSON.parse(row.changes);
      } catch {
        // Keep raw string if not JSON
      }
      return {
        endorsement_id: row.endorsement_id,
        policy_id: row.policy_id,
        effective_date: row.effective_date,
        change_type: row.change_type,
        changes: parsedChanges,
        premium_delta: row.premium_delta,
        status: row.status,
        notes: row.notes,
        created_at: row.created_at,
        updated_at: row.updated_at,
      };
    });

    return c.json({ data });
  },
);

// ── Create endorsement ────────────────────────────────────────────────

const CHANGE_TYPES = [
  "add_coverage",
  "remove_coverage",
  "modify_coverage",
  "add_vehicle",
  "remove_vehicle",
  "add_driver",
  "remove_driver",
  "address_change",
  "other",
] as const;

const NON_ENDORSABLE_STATUSES = ["cancelled", "expired", "non_renewed"];

policiesRouter.post(
  "/:id/endorsements",
  requireScopes("ams:policies:endorsements"),
  async (c) => {
    const policyId = c.req.param("id");
    const rawBody = await c.req.json();
    if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
      throw validationError([
        { field: "body", message: "Request body must be a JSON object.", code: "invalid_format" },
      ]);
    }
    const body = rawBody as Record<string, any>;

    // Validate request body
    throwIfErrors([
      checkRequired("effective_date", body.effective_date),
      checkCalendarDate(
        "effective_date",
        body.effective_date,
        "effective_date must be YYYY-MM-DD.",
      ),
      checkRequired("change_type", body.change_type),
      checkEnum("change_type", body.change_type, CHANGE_TYPES),
      checkRequired("changes", body.changes),
      checkMaxLength("notes", body.notes, 2000),
    ]);

    // Verify policy exists
    const policy = await prisma.policy.findUnique({
      where: { policy_id: policyId },
      select: {
        policy_id: true,
        client_id: true,
        policy_type: true,
        effective_date: true,
        expiration_date: true,
        status: true,
      },
    });

    if (!policy) {
      throw notFoundError("policy");
    }

    // Check policy status allows endorsement
    if (NON_ENDORSABLE_STATUSES.includes(policy.status)) {
      throw conflictError(
        `Cannot endorse policy ${policyId}: policy status is '${policy.status}'.`,
      );
    }

    // ── Service-Layer E&O & Statutory Compliance Firewall ─────────────
    let hasApprovedBackdatingEscalation = false;
    if (body.escalation_id) {
      const esc = await prisma.escalation.findUnique({
        where: { escalation_id: String(body.escalation_id) },
        select: { status: true, client_id: true, policy_id: true, reason: true },
      });
      hasApprovedBackdatingEscalation =
        esc?.status === "approved" &&
        esc.client_id === policy.client_id &&
        (esc.policy_id === null || esc.policy_id === policyId) &&
        esc.reason === "backdating";
    }

    if (!hasApprovedBackdatingEscalation) {
      const today = getBackdatingFloor();
      const effectiveFloor =
        policy.effective_date > today ? policy.effective_date : today;
      const backdateCheck = validateBackdating(
        body.effective_date,
        effectiveFloor,
      );
      if (!backdateCheck.valid) {
        throw eoFirewallError(
          "E_EO_BACKDATING_PROHIBITED",
          backdateCheck.message,
          "effective_date",
        );
      }
    }

    // 2. 10-State statutory auto minimum guard (UNCONDITIONAL — statutory law cannot be waived)
    // Enforce against both the state pinned on the policy at issuance/seed and the client's current address_state.
    if (policy.policy_type === "personal_auto") {
      const client = await prisma.client.findUnique({
        where: { id: policy.client_id },
        select: { address_state: true },
      });
      const candidateStates: Array<string | null> = [];
      const pinnedState = getPinnedPolicyState(policyId);
      if (pinnedState) candidateStates.push(pinnedState);
      const currentState = client?.address_state?.trim().toUpperCase() || undefined;
      if (currentState && currentState !== pinnedState) candidateStates.push(currentState);
      if (candidateStates.length === 0) candidateStates.push(null);
      for (const state of candidateStates) {
        const stateCheck = validateStateMinimums(state, body.changes);
        if (!stateCheck.valid) {
          throw eoFirewallError(
            "E_EO_STATE_MINIMUM_VIOLATION",
            stateCheck.message,
            "changes",
          );
        }
      }
    }

    // Generate endorsement ID
    const simNow = getSimulatedNow();
    const year = simNow.getUTCFullYear();
    const seq = String(Math.floor(simRandom() * 1_000_000)).padStart(6, "0");
    const endorsementId = `END-${year}-${seq}`;

    const now = simNow.toISOString();

    const record = {
      endorsement_id: endorsementId,
      policy_id: policyId,
      effective_date: body.effective_date,
      change_type: body.change_type,
      changes: JSON.stringify(body.changes),
      premium_delta: 0,
      status: "pending_review",
      notes: body.notes ?? null,
      created_at: now,
      updated_at: now,
    };

    await prisma.endorsement.create({ data: record });

    return c.json(
      {
        endorsement_id: record.endorsement_id,
        policy_id: record.policy_id,
        effective_date: record.effective_date,
        change_type: record.change_type,
        changes: body.changes,
        premium_delta: record.premium_delta,
        status: record.status,
        notes: record.notes,
        created_at: record.created_at,
        updated_at: record.updated_at,
      },
      201,
    );
  },
);

export { policiesRouter };
