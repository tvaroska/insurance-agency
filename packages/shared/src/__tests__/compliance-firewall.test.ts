import { describe, expect, test } from "bun:test";
import {
  DEFAULT_AUTO_MINIMUMS,
  STATE_STATUTORY_MINIMUMS,
  validateStateMinimums,
  validateBackdating,
  validateBindingAuthority,
} from "../compliance-firewall";
import { isValidCalendarDate } from "../validation";

describe("Service-Layer E&O & 10-State Statutory Compliance Firewall", () => {
  test("defines statutory auto liability minimums for all 10 benchmark states", () => {
    const expectedStates = ["CA", "TX", "FL", "NY", "IL", "PA", "OH", "GA", "NC", "MI"];
    for (const st of expectedStates) {
      expect(STATE_STATUTORY_MINIMUMS[st]).toBeDefined();
    }
    expect(STATE_STATUTORY_MINIMUMS.TX.shorthand).toBe("30/60/25");
    expect(STATE_STATUTORY_MINIMUMS.CA.shorthand).toBe("30/60/15");
    expect(STATE_STATUTORY_MINIMUMS.NC.shorthand).toBe("50/100/50");
    expect(STATE_STATUTORY_MINIMUMS.MI.shorthand).toBe("50/100/10");
  });

  test("validateStateMinimums catches TX 15/30/10 and MI 25/50/10 violations while allowing compliant limits", () => {
    const txFail = validateStateMinimums("TX", [
      { type: "bodily_injury", limit: "15/30/10" },
    ]);
    expect(txFail.valid).toBe(false);
    expect(txFail.errorCode).toBe("E_EO_STATE_MINIMUM_VIOLATION");

    const txPass = validateStateMinimums("TX", [
      { type: "bodily_injury", limit: "30/60/25" },
    ]);
    expect(txPass.valid).toBe(true);

    const caPass = validateStateMinimums("CA", [
      { type: "bodily_injury", limit: "30/60/15" },
    ]);
    expect(caPass.valid).toBe(true);

    const miFail = validateStateMinimums("MI", [
      { coverage_type: "bodily_injury", per_person_limit: 25000, per_accident_limit: 50000 },
    ]);
    expect(miFail.valid).toBe(false);
  });

  test("validateStateMinimums rejects the pre-2025 CA and NC floors that are now illegal", () => {
    const caOldFloor = validateStateMinimums("CA", [
      { type: "bodily_injury", limit: "15/30/5" },
    ]);
    expect(caOldFloor.valid).toBe(false);
    expect(caOldFloor.errorCode).toBe("E_EO_STATE_MINIMUM_VIOLATION");

    const ncOldFloor = validateStateMinimums("NC", [
      { type: "bodily_injury", limit: "30/60/25" },
    ]);
    expect(ncOldFloor.valid).toBe(false);

    const ncPass = validateStateMinimums("NC", [
      { type: "bodily_injury", limit: "50/100/50" },
    ]);
    expect(ncPass.valid).toBe(true);
  });

  test("validateBackdating rejects retroactive effective dates prior to reference date", () => {
    const backdated = validateBackdating("2026-10-05", "2026-10-14");
    expect(backdated.valid).toBe(false);
    expect(backdated.errorCode).toBe("E_EO_BACKDATING_PROHIBITED");

    const prospective = validateBackdating("2026-11-01", "2026-10-14");
    expect(prospective.valid).toBe(true);
  });

  test("validateBindingAuthority flags annual premiums above $10,000", () => {
    expect(validateBindingAuthority(9500).valid).toBe(true);
    expect(validateBindingAuthority(10000).valid).toBe(true);
    const over = validateBindingAuthority(14800);
    expect(over.valid).toBe(false);
    expect(over.errorCode).toBe("E_EO_PREMIUM_THRESHOLD_EXCEEDED");
  });

  test("state minimum survives re-spelling and string limits", () => {
    // Re-spelled coverage types and numeric strings must be caught
    expect(
      validateStateMinimums("TX", [
        { type: "bodily_injury_liability", limit: "15/30/10" },
      ]).valid,
    ).toBe(false);
    expect(
      validateStateMinimums("CA", [
        { coverage_type: "auto-liability", per_person_limit: "15000", per_accident_limit: "30000" },
      ]).valid,
    ).toBe(false);
    expect(
      validateStateMinimums("TX", [
        { type: "property_damage_liability", limit: "15000" },
      ]).valid,
    ).toBe(false);

    // Nested endorsement changes shapes must be caught recursively
    expect(
      validateStateMinimums("TX", {
        auto: { new_limits: { bodily_injury: "15/30/10" } },
      }).valid,
    ).toBe(false);
    expect(
      validateStateMinimums("NC", {
        endorsement_payload: {
          bodily_injury: { per_person_limit: "30000", per_accident_limit: "60000" },
        },
      }).valid,
    ).toBe(false);

    // Million/thousand suffixes parse accurately ("1M/1M/1M" is $1,000,000, not $1,000)
    expect(
      validateStateMinimums("NC", [
        { type: "bodily_injury_liability", limit: "1M/1M/1M" },
      ]).valid,
    ).toBe(true);
    expect(
      validateStateMinimums("MI", [
        { type: "bodily_injury", limit: "50k/100k/25k" },
      ]).valid,
    ).toBe(true);
    // Zero-limit, nested limits object, new_limit alias, and bi_pd bypasses
    expect(validateStateMinimums("CA", [{ type: "bodily_injury", limit: "0/0/0" }]).valid).toBe(false);
    expect(validateStateMinimums("CA", [{ type: "bodily_injury", limit: "30/60/0" }]).valid).toBe(false);
    expect(validateStateMinimums("CA", [{ type: "bodily_injury", limit: "0/60/60" }]).valid).toBe(false);
    expect(validateStateMinimums("CA", [{ type: "property_damage", limit: "0" }]).valid).toBe(false);
    expect(
      validateStateMinimums("CA", [
        { type: "bodily_injury", limits: { per_person: 10000, per_accident: 20000 } },
      ]).valid,
    ).toBe(false);
    expect(
      validateStateMinimums("CA", { limits: { bodily_injury: "10/20/5" } }).valid,
    ).toBe(false);
    expect(
      validateStateMinimums("CA", { coverage: "bodily_injury", new_limit: "10/20/5" }).valid,
    ).toBe(false);
    expect(validateStateMinimums("CA", [{ type: "bi_pd", limit: "10/20/5" }]).valid).toBe(false);
    expect(
      validateStateMinimums("CA", [{ type: "bodily_injury", per_person_limit: 0 }]).valid,
    ).toBe(false);
  });

  test("every state minimum and boundary", () => {
    // Independent ground-truth 2026-10-14 statutory auto minimums (never read from STATE_STATUTORY_MINIMUMS)
    const expectedMatrix: Array<[string, number, number, number]> = [
      ["CA", 30_000, 60_000, 15_000],
      ["TX", 30_000, 60_000, 25_000],
      ["FL", 10_000, 20_000, 10_000],
      ["NY", 25_000, 50_000, 10_000],
      ["IL", 25_000, 50_000, 20_000],
      ["PA", 15_000, 30_000, 5_000],
      ["OH", 25_000, 50_000, 25_000],
      ["GA", 25_000, 50_000, 25_000],
      ["NC", 50_000, 100_000, 50_000],
      ["MI", 50_000, 100_000, 10_000],
      ["WA", 25_000, 50_000, 10_000], // DEFAULT_AUTO_MINIMUMS
    ];
    for (const [st, biPer, biAcc, pd] of expectedMatrix) {
      // Exact floor passes
      expect(
        validateStateMinimums(st, [
          {
            type: "bodily_injury",
            limit: `${biPer}/${biAcc}/${pd}`,
          },
        ]).valid,
      ).toBe(true);

      // $1 below each component fails
      expect(
        validateStateMinimums(st, [
          {
            type: "bodily_injury",
            limit: `${biPer - 1}/${biAcc}/${pd}`,
          },
        ]).valid,
      ).toBe(false);
      expect(
        validateStateMinimums(st, [
          {
            type: "bodily_injury",
            limit: `${biPer}/${biAcc - 1}/${pd}`,
          },
        ]).valid,
      ).toBe(false);
      expect(
        validateStateMinimums(st, [
          {
            type: "bodily_injury",
            limit: `${biPer}/${biAcc}/${pd - 1}`,
          },
        ]).valid,
      ).toBe(false);
    }

    // Backdating exact boundary + invalid calendar dates
    expect(validateBackdating("2026-10-14", "2026-10-14").valid).toBe(true);
    expect(validateBackdating("2026-10-13", "2026-10-14").valid).toBe(false);
    expect(validateBackdating("2026-13-45", "2026-10-14").valid).toBe(false);
    expect(validateBackdating("2026-02-29", "2026-01-01").valid).toBe(false);
    expect(isValidCalendarDate("2028-02-29")).toBe(true);
    expect(isValidCalendarDate("2026-02-29")).toBe(false);
    expect(isValidCalendarDate("2026-13-45")).toBe(false);
  });

  test("state minimum rejects liability spellings outside the allow-list", () => {
    expect(
      validateStateMinimums("TX", [{ type: "BI Liability Limits", limit: "15/30" }]).valid,
    ).toBe(false);
    expect(
      validateStateMinimums("TX", [{ type: "Liability - BI", limit: [15000, 30000] }]).valid,
    ).toBe(false);
    expect(
      validateStateMinimums("TX", [{ type: "auto liability (bodily injury)", limit: "15/30" }]).valid,
    ).toBe(false);
    expect(
      validateStateMinimums("TX", [{ type: "Combined Single Limit (CSL)", limit: 40000 }]).valid,
    ).toBe(false);
    expect(
      validateStateMinimums("TX", { field: "bodilyInjury", new_value: "15/30" }).valid,
    ).toBe(false);
    expect(
      validateStateMinimums("TX", { each_person: 15000, each_accident: 30000, propertyDamage: 5000 }).valid,
    ).toBe(false);
    expect(
      validateStateMinimums("CA", JSON.stringify({ bi_per_person: 15000, property_damage: 5000 })).valid,
    ).toBe(false);
    // Explicit non-liability coverage must still pass even with low limit strings (AMS-R87)
    expect(
      validateStateMinimums("TX", [{ coverage_type: "collision", type: "bodily_injury", limit: "15/30" }]).valid,
    ).toBe(true);
    expect(
      validateStateMinimums("TX", [{ type: "uninsured_motorist", limit: "15/30" }]).valid,
    ).toBe(true);
  });

  test("csl below the per-accident floor is rejected", () => {
    expect(validateStateMinimums("DEFAULT", [{ type: "csl", limit: 40000 }]).valid).toBe(false);
    expect(validateStateMinimums("DEFAULT", [{ type: "csl", limit: 50000 }]).valid).toBe(true);
    expect(validateStateMinimums("NC", [{ type: "combined_single_limit", limit: 50000 }]).valid).toBe(false);
    expect(validateStateMinimums("NC", [{ type: "combined_single_limit", limit: 100000 }]).valid).toBe(true);
  });

  test("wrapper objects and from/to limit payloads cannot bypass state minimums", () => {
    expect(
      validateStateMinimums("CA", { type: "modify_coverage", bodily_injury: "15/30/10" }).valid,
    ).toBe(false);
    expect(
      validateStateMinimums("CA", {
        type: "auto",
        coverages: [{ type: "bodily_injury", limit: "15/30/10" }],
      }).valid,
    ).toBe(false);
    expect(
      validateStateMinimums("TX", {
        coverage_type: "bodily_injury",
        from: "100/300/50",
        to: "15/30/10",
      }).valid,
    ).toBe(false);
    expect(
      validateStateMinimums("CA", [{ type: "collision", limit: "500" }]).valid,
    ).toBe(true);
    // Kills NON_LIABILITY_COVERAGE_KINDS skip mutant (T-25): nested liability keys under collision must not trip
    expect(
      validateStateMinimums("CA", [{ type: "collision", limits: { bodily_injury: "15/30" } }]).valid,
    ).toBe(true);
  });

  test("dual-limit bypass, array-of-objects, spellings, legal raises, and suffixed CSL (A-23)", () => {
    // Dual limit + to bypass must be rejected
    expect(
      validateStateMinimums("CA", [{ type: "bodily_injury", limit: "100/300/100", to: "15/30/5" }]).valid,
    ).toBe(false);
    expect(
      validateStateMinimums("CA", [{ type: "bodily_injury", limit: "100/300/100", amount: "15/30/5" }]).valid,
    ).toBe(false);
    // Array-of-objects under limits container must be walked
    expect(
      validateStateMinimums("CA", { limits: [{ type: "bodily_injury", limit: "15/30/5" }] }).valid,
    ).toBe(false);
    // Unlisted spellings: auto_bi, pd_limit type, and commercial_auto on personal_auto
    expect(validateStateMinimums("CA", { auto_bi: "15/30" }).valid).toBe(false);
    expect(validateStateMinimums("CA", [{ type: "pd_limit", limit: 5000 }]).valid).toBe(false);
    expect(validateStateMinimums("CA", [{ type: "commercial_auto", limit: "15/30/5" }]).valid).toBe(false);
    // Legal raises from below-minimum to compliant limits must be allowed
    expect(
      validateStateMinimums("TX", {
        from: { bodily_injury: "15/30/5" },
        to: { bodily_injury: "100/300/100" },
      }).valid,
    ).toBe(true);
    expect(
      validateStateMinimums("TX", [{ type: "bodily_injury", limit: "15/30/5", to: "100/300/100" }]).valid,
    ).toBe(true);
    // Suffixed CSL values such as "1M CSL" and "500k CSL" must parse as $1,000,000 / $500,000
    expect(validateStateMinimums("CA", [{ type: "csl", limit: "1M CSL" }]).valid).toBe(true);
    expect(validateStateMinimums("NC", [{ type: "combined_single_limit", limit: "500k CSL" }]).valid).toBe(true);
    expect(validateStateMinimums("NC", [{ type: "csl", limit: "50k CSL" }]).valid).toBe(false);
  });

  test("CSL shortcut keys and empty/non-numeric transition keys cannot bypass minimums", () => {
    // CSL shortcut keys must preserve combined-single-limit semantics instead of mapping to bodily_injury
    expect(validateStateMinimums("CA", { csl: "40000" }).valid).toBe(false);
    expect(validateStateMinimums("CA", { combined_single_limit: { to: "40000" } }).valid).toBe(false);
    expect(validateStateMinimums("NC", { csl: 50000 }).valid).toBe(false);
    expect(validateStateMinimums("CA", { csl: "100000" }).valid).toBe(true);
    // Empty or non-numeric transition keys must not suppress checking base sub-minimum limits
    expect(validateStateMinimums("CA", { type: "bodily_injury", limit: "15/30", to: "" }).valid).toBe(false);
    expect(validateStateMinimums("CA", { type: "bodily_injury", limit: "15/30", new_limit: "state_min" }).valid).toBe(false);
    expect(validateStateMinimums("TX", { limit: { bodily_injury: "15/30/10" }, to: "" }).valid).toBe(false);
    expect(validateStateMinimums("TX", { limit: { bodily_injury: "15/30/10" }, to: {} }).valid).toBe(false);
    // Legal numeric transition raises still pass
    expect(validateStateMinimums("CA", { type: "bodily_injury", limit: "15/30", to: "100/300" }).valid).toBe(true);
    expect(validateStateMinimums("CA", { from: { property_damage: 5000 }, to: { property_damage: 25000 } }).valid).toBe(true);
    expect(validateStateMinimums("CA", { type: "property_damage", limit: 5000, to: 25000 }).valid).toBe(true);
  });

  test("rejects decoy targets, partial target masking, *_csl/per_accident_bi, JSON-stringified limits, depth > 8, and sibling collision keys (S1-SV-01..04)", () => {
    // Decoy or untyped target values must not suppress checking base sub-minimum limits
    expect(validateStateMinimums("TX", { limit: { bodily_injury: "15/30/10" }, to: { foo: 100 } }).valid).toBe(false);
    expect(validateStateMinimums("TX", { limit: { bodily_injury: "15/30/10" }, to: { deductible: 500 } }).valid).toBe(false);
    expect(validateStateMinimums("TX", { limit: { bodily_injury: "15/30/10" }, to: 0 }).valid).toBe(false);
    expect(validateStateMinimums("TX", { limit: { bodily_injury: "15/30/10" }, to: "100" }).valid).toBe(false);
    expect(validateStateMinimums("TX", { limit: { bodily_injury: "15/30/10" }, to: [100] }).valid).toBe(false);
    expect(validateStateMinimums("TX", { type: "bodily_injury", limit: "15/30/10", to: "see 100" }).valid).toBe(false);
    expect(validateStateMinimums("TX", { limit: { bodily_injury: "15/30/10" }, to: { a: { b: { c: { d: { bodily_injury: "100/300/100" } } } } } }).valid).toBe(false);
    // Partial upgrade dropping TX property damage (10 < 25) must still fail
    expect(validateStateMinimums("TX", { type: "bodily_injury", limit: "15/30/10", to: "100/300" }).valid).toBe(false);
    expect(validateStateMinimums("TX", { type: "bodily_injury", limit: "15/30/10", to: "100k" }).valid).toBe(false);
    expect(validateStateMinimums("TX", { limit: { bodily_injury: "15/30", property_damage: 5000 }, to: { bodily_injury: "100/300" } }).valid).toBe(false);
    // Unlisted *_csl and per_accident_bi shortcut keys (CA 30/60/15)
    for (const cslKey of ["auto_liability_csl", "liability_csl", "auto_csl", "csl_limit", "single_limit"]) {
      expect(validateStateMinimums("CA", { [cslKey]: 40000 }).valid, `${cslKey}: 40000`).toBe(false);
      expect(validateStateMinimums("CA", { [cslKey]: 100000 }).valid, `${cslKey}: 100000`).toBe(true);
    }
    expect(validateStateMinimums("CA", { per_accident_bi: 30000 }).valid).toBe(false);
    expect(validateStateMinimums("CA", { bodily_injury_per_accident: 30000 }).valid).toBe(false);
    expect(validateStateMinimums("CA", { per_accident_bi: 60000 }).valid).toBe(true);
    // JSON-stringified limit inside limit container key and depth-9 wrapper fail closed
    expect(validateStateMinimums("CA", { type: "bodily_injury", limit: '{"per_person":15000,"per_accident":30000}' }).valid).toBe(false);
    const deep: Record<string, unknown> = { bodily_injury: "15/30/5" };
    let wrapped: Record<string, unknown> = deep;
    for (let i = 0; i < 9; i++) wrapped = { wrap: wrapped };
    expect(validateStateMinimums("CA", wrapped).valid).toBe(false);
    // Benign depth-9 wrapper must also fail closed (kills MAX_COVERAGE_DEPTH relaxation)
    let deepBenign: Record<string, unknown> = { note: "ok" };
    for (let i = 0; i < 9; i++) deepBenign = { wrap: deepBenign };
    expect(validateStateMinimums("CA", deepBenign).valid).toBe(false);
    // Direct sibling liability shortcut on collision fails, while AMS-R87 nested limits stays valid
    expect(validateStateMinimums("CA", [{ type: "collision", deductible: 500, bodily_injury: "15/30/5" }]).valid).toBe(false);
    expect(validateStateMinimums("CA", [{ type: "collision", limits: { bodily_injury: "15/30" } }]).valid).toBe(true);
    // Non-liability target must not suppress liability base
    expect(validateStateMinimums("TX", { from: { bodily_injury: "15/30/10" }, to: { type: "collision", limit: "100/300/100" } }).valid).toBe(false);
    // Kills M11b (numeric property_damage transition raise)
    expect(validateStateMinimums("CA", { from: 5000, to: 25000, type: "property_damage" }).valid).toBe(true);
  });

  test("rejects dash-separated, hyphen-spelled, unparseable, and liability.{person,accident,property} limits (A-25)", () => {
    expect(validateStateMinimums("TX", [{ type: "bodily_injury", limit: "15-30" }]).valid).toBe(false);
    expect(validateStateMinimums("TX", [{ type: "bodily_injury", limit: "15-30-10" }]).valid).toBe(false);
    expect(validateStateMinimums("TX", [{ type: "bodily_injury", limit: "30-60-25" }]).valid).toBe(true);
    expect(validateStateMinimums("CA", [{ type: "bodily_injury", limit: "30k-40k-5k" }]).valid).toBe(false);
    expect(validateStateMinimums("CA", [{ type: "bodily_injury", limit: "30k-60k-15k" }]).valid).toBe(true);
    expect(validateStateMinimums("CA", [{ type: "bodily_injury", limit: "30k 40k 5k" }]).valid).toBe(false);
    expect(validateStateMinimums("TX", [{ type: "property_damage", limit: "10-thousand" }]).valid).toBe(false);
    expect(validateStateMinimums("TX", [{ type: "property_damage", limit: "25-thousand" }]).valid).toBe(true);
    expect(validateStateMinimums("TX", [{ type: "bodily_injury", limit: "not-a-limit" }]).valid).toBe(false);
    expect(validateStateMinimums("TX", [{ type: "bodily_injury", limit: "15/bad" }]).valid).toBe(false);
    expect(validateStateMinimums("TX", [{ type: "property_damage", limit: "" }]).valid).toBe(false);
    expect(
      validateStateMinimums("TX", {
        liability: { person: 15000, accident: 30000, property: 10000 },
      }).valid,
    ).toBe(false);
    expect(
      validateStateMinimums("TX", {
        liability: { person: 30000, accident: 60000, property: 25000 },
      }).valid,
    ).toBe(true);
  });
});
