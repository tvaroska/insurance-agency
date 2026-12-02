import { describe, expect, test } from "bun:test";
import {
  STATUS_TRANSITIONS,
  assertAdjusterEligible,
  assertStatusTransitionAllowed,
  formatNextClaimId,
  normalizeFnolBody,
  planAdjusterAssignment,
  planClaimPatch,
  planFnolCreation,
  type AdjusterRecord,
  type ClaimRecord,
} from "../domain/claims-domain";

describe("Pure claims domain module (A-6, zero Prisma I/O)", () => {
  const sampleAdjuster: AdjusterRecord = {
    adjuster_id: "ADJ-001",
    first_name: "Alex",
    last_name: "Rivera",
    email: "alex@evergreen.test",
    phone: null,
    specialty: "auto",
    active: 1,
    max_open_claims: 3,
    created_at: "2026-01-01T00:00:00.000Z",
  };

  test("normalizes FNOL aliases without mutating caller input", () => {
    const raw = {
      loss_type: "auto_collision",
      description: "Rear-end collision",
      estimated_loss: 4200,
    };
    const norm = normalizeFnolBody(raw);
    expect(norm.claim_type).toBe("auto_collision");
    expect(norm.loss_description).toBe("Rear-end collision");
    expect(norm.reserve_amount).toBe(4200);
    expect("claim_type" in raw).toBe(false);
  });

  test("computes sequential claim IDs from max(lastSeq, count)", () => {
    expect(formatNextClaimId(2026, null, 0)).toBe("CLM-2026-000001");
    expect(formatNextClaimId(2026, "CLM-2026-000014", 10)).toBe("CLM-2026-000015");
    expect(formatNextClaimId(2026, "CLM-2026-000002", 9)).toBe("CLM-2026-000010");
  });

  test("enforces adjuster active and capacity guards", async () => {
    const captureHttpError = async (fn: () => void) => {
      try {
        fn();
        return null;
      } catch (err: any) {
        return { status: err.status, body: await err.getResponse().json() };
      }
    };

    const missing = await captureHttpError(() => assertAdjusterEligible(null, 0, "assign"));
    expect(missing?.status).toBe(404);
    expect(missing?.body.error_code).toBe("NOT_FOUND");

    const inactive = await captureHttpError(() =>
      assertAdjusterEligible({ ...sampleAdjuster, active: 0 }, 0, "fnol"),
    );
    expect(inactive?.status).toBe(400);
    expect(inactive?.body.details?.[0]?.code).toBe("invalid_enum");

    const atCap = await captureHttpError(() => assertAdjusterEligible(sampleAdjuster, 3, "assign"));
    expect(atCap?.status).toBe(400);
    expect(atCap?.body.details?.[0]?.code).toBe("out_of_range");

    expect(() => assertAdjusterEligible(sampleAdjuster, 2, "assign")).not.toThrow();
  });

  test("enforces strict forward-only state machine and timeline planning", async () => {
    expect(STATUS_TRANSITIONS.settled).toEqual([]);
    expect(STATUS_TRANSITIONS.denied).toEqual([]);
    expect(() => assertStatusTransitionAllowed("reported", "assigned")).not.toThrow();

    let jumpErr: any = null;
    try {
      assertStatusTransitionAllowed("reported", "settled");
    } catch (e) {
      jumpErr = e;
    }
    expect(jumpErr?.status).toBe(400);
    expect((await jumpErr.getResponse().json()).details?.[0]).toMatchObject({
      field: "status",
      code: "invalid_enum",
    });

    let backErr: any = null;
    try {
      assertStatusTransitionAllowed("settled", "investigating");
    } catch (e) {
      backErr = e;
    }
    expect(backErr?.status).toBe(400);
    expect((await backErr.getResponse().json()).details?.[0]).toMatchObject({
      field: "status",
      code: "invalid_enum",
    });

    const { claim, timelineEvents } = planFnolCreation(
      {
        policy_id: "POL-1",
        client_id: "CLI-1",
        claim_type: "auto_collision",
        loss_date: "2026-10-10",
        loss_description: "Fender bender",
        reserve_amount: 1500,
      },
      "ADJ-001",
      "CLM-2026-000001",
      "2026-10-14",
      "2026-10-14T12:00:00.000Z",
    );
    expect(claim.status).toBe("assigned");
    expect(timelineEvents.map((e) => e.event_type)).toEqual(["status_change", "assignment"]);

    const patchPlan = planClaimPatch(
      claim,
      { status: "investigating", reserve_amount: 2500, notes: "Inspection scheduled" },
      "2026-10-14T13:00:00.000Z",
    );
    expect(patchPlan.updates.status).toBe("investigating");
    expect(patchPlan.timelineEvents.map((e) => e.event_type)).toEqual([
      "status_change",
      "reserve_change",
      "note",
    ]);

    const reportedClaim: ClaimRecord = { ...claim, status: "reported", adjuster_id: null };
    const assignPlan = planAdjusterAssignment(reportedClaim, sampleAdjuster, "2026-10-14T14:00:00.000Z");
    expect(assignPlan.updates.status).toBe("assigned");
    expect(assignPlan.timelineEvents.map((e) => e.event_type)).toEqual(["assignment", "status_change"]);
  });
});
