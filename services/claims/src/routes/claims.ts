import { Hono } from "hono";
import {
  requireScopes,
  parsePaginationParams,
  paginatedResponse,
  notFoundError,
  checkRequired,
  throwIfErrors,
  getSimulatedNow,
  getSimulatedToday,
  nextSimulatedEpochMs,
  simRandomHex,
  type AuthVariables,
  type CorrelationVariables,
} from "@evergreen/shared";
import {
  assertAdjusterEligible,
  extractAdjusterId,
  formatNextClaimId,
  normalizeFnolBody,
  planAdjusterAssignment,
  planClaimPatch,
  planDocumentCreation,
  planFnolCreation,
  validateClaimDocumentInput,
  validateClaimPatchInput,
  validateFnolInput,
  validateListClaimsQuery,
  type PlannedTimelineEvent,
} from "../domain/claims-domain";
import { defaultClaimsRepository } from "../adapters/prisma-claims-repository";
import type { ClaimsRepository } from "../ports/claims-repository";

type AppVariables = CorrelationVariables & AuthVariables;

async function recordTimelineEvents(
  repo: ClaimsRepository,
  events: PlannedTimelineEvent[],
): Promise<void> {
  for (const evt of events) {
    await repo.createTimelineEvent({
      event_id: `EVT-${simRandomHex(8)}`,
      claim_id: evt.claim_id,
      event_type: evt.event_type,
      description: evt.description,
      old_value: evt.old_value ?? null,
      new_value: evt.new_value ?? null,
      created_by: evt.created_by ?? null,
      created_at: new Date(nextSimulatedEpochMs()).toISOString(),
    });
  }
}

export function createClaimsRouter(repo: ClaimsRepository = defaultClaimsRepository) {
  const router = new Hono<{ Variables: AppVariables }>();

  async function createFnolClaim(rawBody: Record<string, unknown>) {
    const body = normalizeFnolBody(rawBody);
    const adjusterId = extractAdjusterId(body.adjuster_id);
    const today = getSimulatedToday();
    validateFnolInput(body, today);

    if (adjusterId) {
      const adjuster = await repo.findAdjusterById(adjusterId);
      const openCount = adjuster ? await repo.countOpenClaimsForAdjuster(adjusterId) : 0;
      assertAdjusterEligible(adjuster, openCount, "fnol");
    }

    const simNow = getSimulatedNow();
    const year = simNow.getUTCFullYear();
    const { latestClaimId, count } = await repo.findLatestClaimIdByPrefix(`CLM-${year}-`);
    const claimId = formatNextClaimId(year, latestClaimId, count);

    const { claim, timelineEvents } = planFnolCreation(
      body,
      adjusterId,
      claimId,
      today,
      simNow.toISOString(),
    );

    await repo.createClaim(claim);
    await recordTimelineEvents(repo, timelineEvents);
    return claim;
  }

  router.post("/", requireScopes("claims:write"), async (c) => {
    const body = await c.req.json();
    const result = await createFnolClaim(body);
    return c.json(result, 201);
  });

  router.post("/fnol", requireScopes("claims:write"), async (c) => {
    const body = await c.req.json();
    const result = await createFnolClaim(body);
    return c.json(result, 201);
  });

  router.get("/", requireScopes("claims:read"), async (c) => {
    const query = c.req.query();
    validateListClaimsQuery(query);

    const { limit, cursor } = parsePaginationParams(query);
    const rows = await repo.listClaims({
      client_id: query.client_id,
      policy_id: query.policy_id,
      status: query.status,
      claim_type: query.claim_type,
      date_from: query.date_from,
      date_to: query.date_to,
      limit: limit!,
      cursor,
    });

    return c.json(paginatedResponse(rows, limit!, ["created_at", "claim_id"], cursor));
  });

  router.get("/:claim_id", requireScopes("claims:read"), async (c) => {
    const claimId = c.req.param("claim_id");
    const claim = await repo.findClaimById(claimId);
    if (!claim) {
      throw notFoundError("claim");
    }

    const adjuster = claim.adjuster_id ? await repo.findAdjusterById(claim.adjuster_id) : null;
    const timeline = await repo.listTimelineEvents(claimId);
    const documents = await repo.listDocuments(claimId);

    return c.json({
      ...claim,
      adjuster,
      timeline,
      documents,
    });
  });

  router.post("/:claim_id/assign", requireScopes("claims:assign"), async (c) => {
    const claimId = c.req.param("claim_id");
    const body = await c.req.json();
    throwIfErrors([checkRequired("adjuster_id", body.adjuster_id)]);

    const claim = await repo.findClaimById(claimId);
    if (!claim) {
      throw notFoundError("claim");
    }

    const adjuster = await repo.findAdjusterById(body.adjuster_id);
    const openCount = adjuster ? await repo.countOpenClaimsForAdjuster(body.adjuster_id) : 0;
    assertAdjusterEligible(adjuster, openCount, "assign");

    const { updates, timelineEvents } = planAdjusterAssignment(
      claim,
      adjuster,
      getSimulatedNow().toISOString(),
    );

    const updated = await repo.updateClaim(claimId, updates);
    await recordTimelineEvents(repo, timelineEvents);
    return c.json(updated);
  });

  router.patch("/:claim_id", requireScopes("claims:write"), async (c) => {
    const claimId = c.req.param("claim_id");
    const body = await c.req.json();
    validateClaimPatchInput(body);

    const claim = await repo.findClaimById(claimId);
    if (!claim) {
      throw notFoundError("claim");
    }

    const { updates, timelineEvents } = planClaimPatch(
      claim,
      body,
      getSimulatedNow().toISOString(),
    );

    const updated = await repo.updateClaim(claimId, updates);
    await recordTimelineEvents(repo, timelineEvents);
    return c.json(updated);
  });

  router.get("/:claim_id/timeline", requireScopes("claims:read"), async (c) => {
    const claimId = c.req.param("claim_id");
    if (!(await repo.claimExists(claimId))) {
      throw notFoundError("claim");
    }
    const events = await repo.listTimelineEvents(claimId);
    return c.json({ data: events });
  });

  router.post("/:claim_id/documents", requireScopes("claims:documents"), async (c) => {
    const claimId = c.req.param("claim_id");
    const body = await c.req.json();
    validateClaimDocumentInput(body);

    if (!(await repo.claimExists(claimId))) {
      throw notFoundError("claim");
    }

    const { document, timelineEvent } = planDocumentCreation(
      claimId,
      body,
      `DOC-${simRandomHex(8)}`,
      getSimulatedNow().toISOString(),
    );

    await repo.createDocument(document);
    await recordTimelineEvents(repo, [timelineEvent]);
    return c.json(document, 201);
  });

  return router;
}

const claimsRouter = createClaimsRouter();
export { claimsRouter };
