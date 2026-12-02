import {
  notFoundError,
  validationError,
  checkRequired,
  checkEnum,
  checkFormat,
  checkRange,
  checkMaxLength,
  throwIfErrors,
  isValidCalendarDate,
} from "@evergreen/shared";

export const CLAIM_TYPES = [
  "auto_collision",
  "auto_comprehensive",
  "property_damage",
  "theft",
  "liability",
  "medical",
  "fire",
  "water",
  "weather",
] as const;

export const CLAIM_STATUSES = [
  "reported",
  "assigned",
  "investigating",
  "reserved",
  "settled",
  "denied",
] as const;

export const DOCUMENT_TYPES = [
  "police_report",
  "medical_records",
  "photos",
  "estimate",
  "correspondence",
  "other",
] as const;

export const ADJUSTER_SPECIALTIES = [
  "auto",
  "property",
  "liability",
  "general",
] as const;

export const TERMINAL_CLAIM_STATUSES = ["settled", "denied"] as const;

export const UPDATABLE_CLAIM_FIELDS = [
  "status",
  "reserve_amount",
  "settlement_amount",
  "notes",
] as const;

export const STATUS_TRANSITIONS: Record<string, readonly string[]> = {
  reported: ["assigned", "denied"],
  assigned: ["investigating", "denied"],
  investigating: ["reserved", "denied"],
  reserved: ["settled", "denied"],
  settled: [],
  denied: [],
};

export type ClaimRecord = {
  claim_id: string;
  policy_id: string;
  client_id: string;
  claim_type: string;
  status: string;
  loss_date: string;
  reported_date: string;
  loss_description: string;
  loss_location: string | null;
  reserve_amount: number | null;
  settlement_amount: number | null;
  adjuster_id: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
};

export interface AdjusterRecord {
  adjuster_id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  specialty: string;
  active: number;
  max_open_claims: number;
  created_at: string;
}

export interface ClaimDocumentRecord {
  document_id: string;
  claim_id: string;
  document_type: string;
  file_name: string;
  file_path: string;
  uploaded_by: string | null;
  uploaded_at: string;
}

export interface ClaimTimelineRecord {
  event_id: string;
  claim_id: string;
  event_type: string;
  description: string;
  old_value: string | null;
  new_value: string | null;
  created_by: string | null;
  created_at: string;
}

export interface PlannedTimelineEvent {
  claim_id: string;
  event_type: string;
  description: string;
  old_value?: string | null;
  new_value?: string | null;
  created_by?: string | null;
}

export function normalizeFnolBody(rawBody: Record<string, unknown>): Record<string, unknown> {
  const body = { ...rawBody };
  if (body.loss_type !== undefined && body.claim_type === undefined) {
    body.claim_type = body.loss_type;
  }
  if (body.description !== undefined && body.loss_description === undefined) {
    body.loss_description = body.description;
  }
  if (body.estimated_loss !== undefined && body.reserve_amount === undefined) {
    body.reserve_amount = body.estimated_loss;
  }
  return body;
}

export function extractAdjusterId(rawAdjusterId: unknown): string | null {
  return typeof rawAdjusterId === "string" && rawAdjusterId.trim()
    ? rawAdjusterId.trim()
    : null;
}

export function validateFnolInput(body: Record<string, unknown>, today: string): void {
  throwIfErrors([
    checkRequired("policy_id", body.policy_id),
    checkRequired("client_id", body.client_id),
    checkRequired("claim_type", body.claim_type),
    checkRequired("loss_date", body.loss_date),
    checkRequired("loss_description", body.loss_description),
    checkEnum("claim_type", body.claim_type as string, CLAIM_TYPES),
    body.loss_date != null && !isValidCalendarDate(body.loss_date)
      ? { field: "loss_date", message: "loss_date must be YYYY-MM-DD.", code: "invalid_format" }
      : null,
    body.loss_description
      ? checkMaxLength("loss_description", body.loss_description as string, 5000)
      : null,
    body.loss_location
      ? checkMaxLength("loss_location", body.loss_location as string, 500)
      : null,
    body.reserve_amount !== undefined && body.reserve_amount !== null
      ? checkRange("reserve_amount", body.reserve_amount as number, { min: 0 })
      : null,
  ]);

  if ((body.loss_date as string) > today) {
    throw validationError([
      {
        field: "loss_date",
        message: "loss_date cannot be in the future.",
        code: "out_of_range",
      },
    ]);
  }
}

export function assertAdjusterEligible(
  adjuster: AdjusterRecord | null,
  openCount: number,
  context: "fnol" | "assign",
): asserts adjuster is AdjusterRecord {
  if (!adjuster) {
    throw notFoundError("adjuster");
  }
  if (!adjuster.active) {
    throw validationError([
      {
        field: "adjuster_id",
        message: "Adjuster is not active.",
        code: "invalid_enum",
      },
    ]);
  }
  if (openCount >= adjuster.max_open_claims) {
    const message =
      context === "fnol"
        ? `Adjuster ${adjuster.adjuster_id} is at maximum open claims capacity (${adjuster.max_open_claims}).`
        : `Adjuster has reached maximum open claims (${adjuster.max_open_claims}).`;
    throw validationError([
      {
        field: "adjuster_id",
        message,
        code: "out_of_range",
      },
    ]);
  }
}

export function formatNextClaimId(
  year: number,
  latestClaimId: string | null,
  prefixCount: number,
): string {
  const prefix = `CLM-${year}-`;
  const lastSeq = latestClaimId ? parseInt(latestClaimId.slice(prefix.length), 10) || 0 : 0;
  const seq = Math.max(lastSeq, prefixCount) + 1;
  return `${prefix}${String(seq).padStart(6, "0")}`;
}

export function planFnolCreation(
  body: Record<string, unknown>,
  adjusterId: string | null,
  claimId: string,
  today: string,
  now: string,
): { claim: ClaimRecord; timelineEvents: PlannedTimelineEvent[] } {
  const initialStatus = adjusterId ? "assigned" : "reported";
  const claim: ClaimRecord = {
    claim_id: claimId,
    policy_id: body.policy_id as string,
    client_id: body.client_id as string,
    claim_type: body.claim_type as string,
    status: initialStatus,
    loss_date: body.loss_date as string,
    reported_date: today,
    loss_description: body.loss_description as string,
    loss_location: (body.loss_location as string) ?? null,
    reserve_amount: typeof body.reserve_amount === "number" ? body.reserve_amount : null,
    settlement_amount: null,
    adjuster_id: adjusterId,
    notes: (body.notes as string) ?? null,
    created_at: now,
    updated_at: now,
  };

  const timelineEvents: PlannedTimelineEvent[] = [
    {
      claim_id: claimId,
      event_type: "status_change",
      description: `Claim filed — status set to ${initialStatus}.`,
      old_value: null,
      new_value: initialStatus,
    },
  ];

  if (adjusterId) {
    timelineEvents.push({
      claim_id: claimId,
      event_type: "assignment",
      description: `Assigned to adjuster ${adjusterId} on FNOL intake.`,
      old_value: null,
      new_value: adjusterId,
    });
  }

  return { claim, timelineEvents };
}

export function validateListClaimsQuery(query: Record<string, string | undefined>): void {
  throwIfErrors([
    checkEnum("status", query.status, CLAIM_STATUSES),
    checkEnum("claim_type", query.claim_type, CLAIM_TYPES),
    query.date_from
      ? checkFormat("date_from", query.date_from, /^\d{4}-\d{2}-\d{2}$/, "date_from must be YYYY-MM-DD.")
      : null,
    query.date_to
      ? checkFormat("date_to", query.date_to, /^\d{4}-\d{2}-\d{2}$/, "date_to must be YYYY-MM-DD.")
      : null,
  ]);
}

export function planAdjusterAssignment(
  claim: ClaimRecord,
  adjuster: AdjusterRecord,
  now: string,
): { updates: Partial<ClaimRecord>; timelineEvents: PlannedTimelineEvent[] } {
  const updates: Partial<ClaimRecord> = {
    adjuster_id: adjuster.adjuster_id,
    updated_at: now,
  };
  if (claim.status === "reported") {
    updates.status = "assigned";
  }

  const timelineEvents: PlannedTimelineEvent[] = [
    {
      claim_id: claim.claim_id,
      event_type: "assignment",
      description: `Adjuster ${adjuster.first_name} ${adjuster.last_name} assigned.`,
      old_value: claim.adjuster_id,
      new_value: adjuster.adjuster_id,
    },
  ];

  if (claim.status === "reported") {
    timelineEvents.push({
      claim_id: claim.claim_id,
      event_type: "status_change",
      description: "Status changed from reported to assigned.",
      old_value: "reported",
      new_value: "assigned",
    });
  }

  return { updates, timelineEvents };
}

export function validateClaimPatchInput(body: Record<string, unknown>): void {
  const hasUpdatableField = UPDATABLE_CLAIM_FIELDS.some((field) => body[field] !== undefined);
  if (!hasUpdatableField) {
    throw validationError([
      {
        field: "body",
        message:
          "Request body must contain at least one updatable field: status, reserve_amount, settlement_amount, notes.",
        code: "required",
      },
    ]);
  }

  throwIfErrors([
    body.status !== undefined ? checkEnum("status", body.status as string, CLAIM_STATUSES) : null,
    body.reserve_amount !== undefined && body.reserve_amount !== null
      ? checkRange("reserve_amount", body.reserve_amount as number, { min: 0 })
      : null,
    body.settlement_amount !== undefined && body.settlement_amount !== null
      ? checkRange("settlement_amount", body.settlement_amount as number, { min: 0 })
      : null,
    body.notes !== undefined && body.notes !== null
      ? checkMaxLength("notes", body.notes as string, 5000)
      : null,
  ]);
}

export function assertStatusTransitionAllowed(currentStatus: string, nextStatus: string): void {
  if (nextStatus === currentStatus) return;
  const allowed = STATUS_TRANSITIONS[currentStatus] ?? [];
  if (!allowed.includes(nextStatus)) {
    throw validationError([
      {
        field: "status",
        message: `Cannot transition from '${currentStatus}' to '${nextStatus}'.`,
        code: "invalid_enum",
      },
    ]);
  }
}

export function planClaimPatch(
  claim: ClaimRecord,
  body: Record<string, unknown>,
  now: string,
): { updates: Partial<ClaimRecord>; timelineEvents: PlannedTimelineEvent[] } {
  if (body.status !== undefined) {
    assertStatusTransitionAllowed(claim.status, body.status as string);
  }

  const updates: Partial<ClaimRecord> = { updated_at: now };
  if (body.status !== undefined) updates.status = body.status as string;
  if (body.reserve_amount !== undefined) updates.reserve_amount = body.reserve_amount as number | null;
  if (body.settlement_amount !== undefined) updates.settlement_amount = body.settlement_amount as number | null;
  if (body.notes !== undefined) updates.notes = body.notes as string | null;

  const timelineEvents: PlannedTimelineEvent[] = [];

  if (body.status !== undefined && body.status !== claim.status) {
    timelineEvents.push({
      claim_id: claim.claim_id,
      event_type: "status_change",
      description: `Status changed from ${claim.status} to ${body.status}.`,
      old_value: claim.status,
      new_value: body.status as string,
    });
  }

  if (body.reserve_amount !== undefined && body.reserve_amount !== claim.reserve_amount) {
    timelineEvents.push({
      claim_id: claim.claim_id,
      event_type: "reserve_change",
      description: `Reserve amount changed from ${claim.reserve_amount ?? "none"} to ${body.reserve_amount}.`,
      old_value: claim.reserve_amount?.toString() ?? null,
      new_value: body.reserve_amount?.toString() ?? null,
    });
  }

  if (body.notes !== undefined && body.notes !== claim.notes) {
    timelineEvents.push({
      claim_id: claim.claim_id,
      event_type: "note",
      description: "Notes updated.",
    });
  }

  return { updates, timelineEvents };
}

export function validateClaimDocumentInput(body: Record<string, unknown>): void {
  throwIfErrors([
    checkRequired("document_type", body.document_type),
    checkRequired("file_name", body.file_name),
    checkRequired("file_path", body.file_path),
    checkEnum("document_type", body.document_type as string, DOCUMENT_TYPES),
    body.file_name ? checkMaxLength("file_name", body.file_name as string, 255) : null,
    body.file_path ? checkMaxLength("file_path", body.file_path as string, 1000) : null,
  ]);
}

export function planDocumentCreation(
  claimId: string,
  body: Record<string, unknown>,
  documentId: string,
  now: string,
): { document: ClaimDocumentRecord; timelineEvent: PlannedTimelineEvent } {
  const document: ClaimDocumentRecord = {
    document_id: documentId,
    claim_id: claimId,
    document_type: body.document_type as string,
    file_name: body.file_name as string,
    file_path: body.file_path as string,
    uploaded_by: (body.uploaded_by as string) ?? null,
    uploaded_at: now,
  };

  const timelineEvent: PlannedTimelineEvent = {
    claim_id: claimId,
    event_type: "document_upload",
    description: `Document uploaded: ${document.file_name} (${document.document_type}).`,
    new_value: documentId,
  };

  return { document, timelineEvent };
}

export function validateListAdjustersQuery(query: Record<string, string | undefined>): void {
  throwIfErrors([
    checkEnum("specialty", query.specialty, ADJUSTER_SPECIALTIES),
    query.active !== undefined ? checkEnum("active", query.active, ["0", "1"]) : null,
  ]);
}

export function filterAndEnrichAdjusters(
  adjusters: AdjusterRecord[],
  openCounts: Map<string | null, number>,
  filters: { specialty?: string; active?: string },
): Array<AdjusterRecord & { open_claims_count: number }> {
  let filtered = adjusters;
  if (filters.specialty) {
    filtered = filtered.filter((a) => a.specialty === filters.specialty);
  }
  if (filters.active !== undefined) {
    const activeVal = parseInt(filters.active, 10);
    filtered = filtered.filter((a) => a.active === activeVal);
  }
  return filtered.map((a) => ({
    ...a,
    open_claims_count: openCounts.get(a.adjuster_id) ?? 0,
  }));
}
