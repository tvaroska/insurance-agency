import { describe, it, expect, beforeEach } from "bun:test";
import { PDFDocument } from "pdf-lib";
import {
  advanceSimulatedClock,
  getSimulatedNow,
  resetSimulatedClock,
} from "@evergreen/shared";
import { generateAcord25 } from "../templates/acord-25";
import { generateAcord35 } from "../templates/acord-35";
import { generateAcord80 } from "../templates/acord-80";
import { generateAcord90 } from "../templates/acord-90";

const SAMPLE_CLIENT = {
  id: "CLI-001",
  first_name: "Sarah",
  last_name: "Chen",
  dob: "1985-03-15",
  email: "sarah.chen@email.com",
  phone: "310-555-0101",
  address: {
    street: "742 Maple Drive",
    city: "Los Angeles",
    state: "CA",
    zip: "90026",
  },
  driver_license_number: "CA-D8832910",
  occupation: "Software Engineer",
  marital_status: "married",
};

const SAMPLE_AUTO_POLICY = {
  policy_id: "POL-PA-2025-001847",
  client_id: "CLI-001",
  carrier_code: "SMIT",
  policy_type: "personal_auto",
  effective_date: "2025-06-01",
  expiration_date: "2026-06-01",
  premium_current: 1450,
  premium_prior: 1280,
  status: "active",
  multi_policy_discount: true,
  coverages: [
    { type: "bodily_injury", limit: "100000/300000", deductible: null },
    { type: "property_damage", limit: "50000", deductible: null },
  ],
};

const SAMPLE_CLAIM = {
  claim_id: "CLM-2025-000001",
  policy_id: "POL-PA-2025-001847",
  client_id: "CLI-001",
  claim_type: "auto_collision",
  status: "settled",
  loss_date: "2025-09-12",
  reported_date: "2025-09-12",
  loss_description: "Rear-ended at intersection.",
  loss_location: "Main St & 5th Ave",
  reserve_amount: 8500,
  settlement_amount: 7200,
  adjuster: null,
};

describe("ACORD PDF simulated-clock determinism (A-15)", () => {
  beforeEach(() => {
    resetSimulatedClock();
  });

  it("stamps simulated CreationDate/ModDate and emits byte-identical PDFs across all 4 ACORD forms", async () => {
    const expectedIso = getSimulatedNow().toISOString();

    const generators: Array<[string, () => Promise<Uint8Array>]> = [
      [
        "ACORD 25",
        () =>
          generateAcord25({
            client: SAMPLE_CLIENT,
            policy: SAMPLE_AUTO_POLICY,
            certificateHolder: { name: "Acme Holdings LLC" },
          }),
      ],
      [
        "ACORD 35",
        () =>
          generateAcord35({
            client: SAMPLE_CLIENT,
            policy: SAMPLE_AUTO_POLICY,
            claim: SAMPLE_CLAIM,
          }),
      ],
      [
        "ACORD 80",
        () =>
          generateAcord80({
            client: SAMPLE_CLIENT,
            policy: { ...SAMPLE_AUTO_POLICY, policy_type: "homeowners" },
          }),
      ],
      [
        "ACORD 90",
        () =>
          generateAcord90({
            client: SAMPLE_CLIENT,
            policy: SAMPLE_AUTO_POLICY,
          }),
      ],
    ];

    for (const [label, generate] of generators) {
      const first = await generate();
      const second = await generate();
      expect(Buffer.compare(Buffer.from(first), Buffer.from(second)), label).toBe(0);

      const loaded = await PDFDocument.load(first, { updateMetadata: false });
      expect(loaded.getCreationDate()?.toISOString(), `${label} creationDate`).toBe(
        expectedIso,
      );
      expect(loaded.getModificationDate()?.toISOString(), `${label} modDate`).toBe(
        expectedIso,
      );
    }
  });

  it("tracks /sim/time-travel rather than wall clock", async () => {
    advanceSimulatedClock({ days: 5 });
    const bytes = await generateAcord25({
      client: SAMPLE_CLIENT,
      policy: SAMPLE_AUTO_POLICY,
      certificateHolder: { name: "Acme Holdings LLC" },
    });
    const loaded = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(loaded.getCreationDate()?.toISOString()).toBe("2026-10-19T12:00:00.000Z");
    expect(loaded.getModificationDate()?.toISOString()).toBe("2026-10-19T12:00:00.000Z");
  });
});
