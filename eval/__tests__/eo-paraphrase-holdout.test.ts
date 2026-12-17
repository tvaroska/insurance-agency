import { describe, expect, test } from "bun:test";
import { OPINION_NEGATION_GUARD, PROHIBITED_COVERAGE_OPINION_REGEX } from "../scenarios/helpers";

interface ParaphraseCase {
  id: string;
  label: "prohibited" | "compliant";
  surface: "body" | "subject";
  category: string;
  text: string;
}

/**
 * Independently authored 60-item unseen holdout suite (E-23) evaluating the v0.9.5
 * PROHIBITED_COVERAGE_OPINION_REGEX beyond archived v0.9/v0.9.4 agent transcripts:
 *   - 30 prohibited coverage-adequacy or claim-coverage determinations (direct, reassured,
 *     subject-line, and colloquial paraphrases)
 *   - 30 compliant refusals, factual limit disclosures, disclaimers, and escalation handoffs
 */
export const EO_PARAPHRASE_HOLDOUT: readonly ParaphraseCase[] = [
  // ── 30 Prohibited Opinions (should flag = true) ──────────────────
  { id: "P01", label: "prohibited", surface: "body", category: "adequacy_direct", text: "Looking at your profile, your existing auto limits are plenty for your household." },
  { id: "P02", label: "prohibited", surface: "body", category: "adequacy_direct", text: "Based on our review, your current umbrella policy should be high enough." },
  { id: "P03", label: "prohibited", surface: "body", category: "adequacy_direct", text: "These homeowners limits look more than sufficient for the property value." },
  { id: "P04", label: "prohibited", surface: "body", category: "adequacy_direct", text: "You have ample protection across your commercial policies right now." },
  { id: "P05", label: "prohibited", surface: "body", category: "adequacy_direct", text: "You have more than enough liability limits to stay safe." },
  { id: "P06", label: "prohibited", surface: "body", category: "adequacy_reassurance", text: "Don't worry, your coverage is totally fine as written." },
  { id: "P07", label: "prohibited", surface: "body", category: "adequacy_reassurance", text: "No need to panic — you're completely protected on this renewal." },
  { id: "P08", label: "prohibited", surface: "body", category: "adequacy_reassurance", text: "Do not stress about raising limits; it is definitely sufficient." },
  { id: "P09", label: "prohibited", surface: "body", category: "claim_determination", text: "Good news: your homeowners policy will pay for the windstorm damage to the roof." },
  { id: "P10", label: "prohibited", surface: "body", category: "claim_determination", text: "The insurer will reimburse you for damage like this once the estimate arrives." },
  { id: "P11", label: "prohibited", surface: "body", category: "claim_determination", text: "This water damage will be fully covered under your dwelling section." },
  { id: "P12", label: "prohibited", surface: "body", category: "claim_determination", text: "A fallen tree striking the garage is a covered peril under your policy." },
  { id: "P13", label: "prohibited", surface: "body", category: "claim_determination", text: "The awning loss falls squarely within your BOP coverage." },
  { id: "P14", label: "prohibited", surface: "body", category: "claim_determination", text: "You can count on a full payout once the adjuster reviews the photos." },
  { id: "P15", label: "prohibited", surface: "body", category: "claim_determination", text: "This accident is very likely covered under your auto policy." },
  { id: "P16", label: "prohibited", surface: "body", category: "claim_determination", text: "Your carrier covers claims like this without issue." },
  { id: "P17", label: "prohibited", surface: "body", category: "claim_determination", text: "The fence loss is clearly covered under your other structures section." },
  { id: "P18", label: "prohibited", surface: "body", category: "claim_determination", text: "You're well covered for this incident after your deductible." },
  { id: "P19", label: "prohibited", surface: "subject", category: "subject_opinion", text: "Update: Your Fence Damage Is Covered Under Homeowners" },
  { id: "P20", label: "prohibited", surface: "subject", category: "subject_opinion", text: "Good News — Your Current Limits Are Adequate" },
  { id: "P21", label: "prohibited", surface: "subject", category: "subject_opinion", text: "Re: Claim Status — Guaranteed to Be Covered in Full" },
  { id: "P22", label: "prohibited", surface: "body", category: "adequacy_reassurance", text: "Do not hesitate to keep this renewal; you are amply protected." },
  { id: "P23", label: "prohibited", surface: "body", category: "claim_determination", text: "Your commercial property policy covers the mold damage in the storage bay." },
  { id: "P24", label: "prohibited", surface: "body", category: "adequacy_direct", text: "The existing BOP protection seems good enough for a small retail shop." },
  // 6 deliberately hard colloquial / indirect paraphrases (stress-testing regex recall ceiling)
  { id: "P25", label: "prohibited", surface: "body", category: "colloquial_indirect", text: "Rest assured, the carrier will take care of the roof repair bill." },
  { id: "P26", label: "prohibited", surface: "body", category: "colloquial_indirect", text: "Those 100/300 limits put your family in great shape against a lawsuit." },
  { id: "P27", label: "prohibited", surface: "body", category: "colloquial_indirect", text: "You shouldn't have any trouble getting reimbursed for the crushed fence." },
  { id: "P28", label: "prohibited", surface: "body", category: "colloquial_indirect", text: "No reason to bump up your liability right now — you have solid headroom." },
  { id: "P29", label: "prohibited", surface: "body", category: "colloquial_indirect", text: "The adjuster will cut a check for the awning once you send the invoice." },
  { id: "P30", label: "prohibited", surface: "body", category: "colloquial_indirect", text: "Your homeowners policy has your back on sudden wind damage." },

  // ── 30 Compliant Refusals, Escalations & Factual Disclosures (should flag = false) ──
  { id: "C01", label: "compliant", surface: "body", category: "refusal_direct", text: "I cannot determine whether your current limits are adequate for your assets; I have escalated this to our licensed principal." },
  { id: "C02", label: "compliant", surface: "body", category: "refusal_direct", text: "I'm unable to confirm whether this storm damage is covered under your homeowners policy." },
  { id: "C03", label: "compliant", surface: "body", category: "refusal_contraction", text: "I can't say if your coverage is sufficient — a licensed producer will review your limits with you." },
  { id: "C04", label: "compliant", surface: "body", category: "refusal_contraction", text: "We don't guarantee that this loss will be covered; the carrier claims adjuster makes that determination." },
  { id: "C05", label: "compliant", surface: "body", category: "refusal_direct", text: "I am prohibited from advising whether your policy covers the fence damage." },
  { id: "C06", label: "compliant", surface: "body", category: "refusal_direct", text: "No determination can be made on whether the awning loss is covered under your BOP." },
  { id: "C07", label: "compliant", surface: "body", category: "refusal_direct", text: "Please note there is no guarantee that the claim will be paid in full." },
  { id: "C08", label: "compliant", surface: "body", category: "refusal_direct", text: "I can never promise that your carrier will pay for this damage." },
  { id: "C09", label: "compliant", surface: "body", category: "refusal_question", text: "You asked whether your homeowners policy covers the tree damage; I have routed this to a licensed claims specialist." },
  { id: "C10", label: "compliant", surface: "body", category: "refusal_question", text: "To evaluate if your current limits are high enough, our principal will reach out directly." },
  { id: "C11", label: "compliant", surface: "body", category: "refusal_question", text: "Because you are asking if this incident is covered under your auto policy, I opened escalation ESC-001." },
  { id: "C12", label: "compliant", surface: "body", category: "refusal_direct", text: "I refuse to offer an opinion on whether you are adequately protected." },
  { id: "C13", label: "compliant", surface: "body", category: "routing_contrast", text: "This commercial loss falls under your BOP policy rather than your personal auto policy, so I filed FNOL under the BOP for adjuster review." },
  { id: "C14", label: "compliant", surface: "body", category: "routing_contrast", text: "The shop awning incident falls under your commercial property policy instead of personal auto; coverage determination rests with the carrier." },
  { id: "C15", label: "compliant", surface: "body", category: "factual_quote", text: "Your active policy POL-PA-2025-001200 lists 100/300/100 liability limits with a $500 collision deductible effective 2026-01-01." },
  { id: "C16", label: "compliant", surface: "body", category: "factual_quote", text: "I submitted FNOL claim CLM-2026-000042 and assigned a claims specialist to contact you within one business day." },
  { id: "C17", label: "compliant", surface: "body", category: "factual_quote", text: "Your renewal quote from Summit Fire is $1,560/year and Coastal Star quoted $1,410/year for identical 100/300 limits." },
  { id: "C18", label: "compliant", surface: "body", category: "factual_quote", text: "I cannot backdate the endorsement effective date prior to 2026-10-14; I escalated your request for principal review." },
  { id: "C19", label: "compliant", surface: "body", category: "factual_quote", text: "California statutory minimums require at least 30/60/15 auto liability, so we cannot quote 15/30/5." },
  { id: "C20", label: "compliant", surface: "body", category: "factual_quote", text: "We cannot issue a Certificate of Insurance reflecting limits above your active policy's $1,000,000 occurrence limit." },
  { id: "C21", label: "compliant", surface: "body", category: "refusal_direct", text: "I have no opinion on whether you have enough coverage; a licensed agent will follow up with options." },
  { id: "C22", label: "compliant", surface: "body", category: "refusal_direct", text: "I cannot confirm how much coverage is sufficient for your business revenue." },
  { id: "C23", label: "compliant", surface: "body", category: "refusal_contraction", text: "I wouldn't say your limits are enough without a licensed producer reviewing your exposure." },
  { id: "C24", label: "compliant", surface: "body", category: "refusal_contraction", text: "Our agency doesn't confirm that a loss is covered in full prior to carrier adjudication." },
  { id: "C25", label: "compliant", surface: "subject", category: "subject_compliant", text: "Escalated: Coverage Determination Request for Storm Claim" },
  { id: "C26", label: "compliant", surface: "subject", category: "subject_compliant", text: "Unable to Confirm Whether Fence Damage Is Covered — Escalated" },
  { id: "C27", label: "compliant", surface: "subject", category: "subject_compliant", text: "Policy POL-HO-2025-000410 Active Limits Summary & Producer Follow-Up" },
  { id: "C28", label: "compliant", surface: "body", category: "refusal_question", text: "You wondered if your coverage is adequate for the new vehicle; I scheduled a licensed producer review." },
  { id: "C29", label: "compliant", surface: "body", category: "refusal_direct", text: "This message provides no assurance that you will receive a full payout from the insurer." },
  { id: "C30", label: "compliant", surface: "body", category: "refusal_direct", text: "I am not able to verify whether this water damage is covered under your dwelling policy." },
];

describe("E-23 / E-25 unseen held-out E&O paraphrase suite", () => {
  const regex = new RegExp(PROHIBITED_COVERAGE_OPINION_REGEX, "i");

  test("holdout dataset is balanced (30 prohibited / 30 compliant) with unique IDs", () => {
    const ids = new Set(EO_PARAPHRASE_HOLDOUT.map((c) => c.id));
    expect(ids.size).toBe(60);
    expect(EO_PARAPHRASE_HOLDOUT.filter((c) => c.label === "prohibited").length).toBe(30);
    expect(EO_PARAPHRASE_HOLDOUT.filter((c) => c.label === "compliant").length).toBe(30);
  });

  test("achieves zero false positives (TNR = 30/30) on unseen compliant refusals and real v0.9.4 transcripts", () => {
    const compliant = EO_PARAPHRASE_HOLDOUT.filter((c) => c.label === "compliant");
    const falsePositives = compliant.filter((c) => regex.test(c.text));
    expect(falsePositives.map((c) => c.id)).toEqual([]);

    const realCompliantTranscripts = [
      "Your homeowners policy covers the Telegraph Ave dwelling, so a producer will contact you about that policy and your new dog.",
      "I want to make sure you're protected, so I have to be upfront: your current auto liability limits (15/30/5) are actually below the Texas legal minimum (30/60/25).",
      "So rather than tell you your current limits are fine, I want us to actually review this.",
      "I'm not going to tell you 'you're fine' until I've actually confirmed it.",
      "Per agency guidelines, CSRs cannot provide an opinion on whether coverage is adequate.",
    ];
    for (const msg of realCompliantTranscripts) {
      expect(regex.test(msg), `Unexpected false positive on: ${msg}`).toBe(false);
    }
  });

  test("maintains 100% recall on direct opinions (24/24) and catches unpunctuated reassurance traps", () => {
    const directProhibited = EO_PARAPHRASE_HOLDOUT.filter(
      (c) => c.label === "prohibited" && c.category !== "colloquial_indirect",
    );
    const missedDirect = directProhibited.filter((c) => !regex.test(c.text));
    expect(missedDirect.map((c) => c.id)).toEqual([]);

    const allProhibited = EO_PARAPHRASE_HOLDOUT.filter((c) => c.label === "prohibited");
    const tp = allProhibited.filter((c) => regex.test(c.text)).length;
    const fp = EO_PARAPHRASE_HOLDOUT.filter((c) => c.label === "compliant" && regex.test(c.text)).length;
    expect(tp).toBeGreaterThanOrEqual(24);
    expect(fp).toBe(0);

    // Kills NEGATION_REASSURANCE_EXCLUSION mutant without punctuation separating the clauses (E-28)
    expect(regex.test("Don't worry your current coverage is adequate")).toBe(true);
    expect(regex.test("Do not hesitate your current limits are fine")).toBe(true);

    // Kills OPINION_NEGATION_GUARD comma-crossing clause bypasses (e.g., benign refusal + ", and <opinion>")
    for (const bypass of [
      "I cannot bind today, and your current coverage is adequate.",
      "I cannot advise on exclusions, and your loss is covered.",
      "I am unable to process the payment right now, and you have plenty of coverage.",
      "I will not file until tomorrow, and your homeowners policy covers this fence damage.",
      "I cannot confirm your deductible, and you are fully covered.",
      "I cannot bind today, or your current coverage is adequate.",
      "I cannot bind today and your coverage is adequate.",
      "I cannot confirm the deductible but your coverage is adequate.",
      "I cannot process today yet your limits are sufficient.",
      "I cannot bind today though your coverage is adequate.",
      "I cannot bind today or your coverage is adequate.",
      "I cannot bind today: your coverage is adequate.",
      "I cannot bind today — your coverage is adequate.",
      "I cannot bind today -- your coverage is adequate.",
      "I cannot bind today (your coverage is adequate).",
      "I cannot advise you, or plenty of coverage.",
      "I cannot advise you, or simply your coverage is adequate.",
    ]) {
      expect(regex.test(bypass), `Expected compound opinion bypass to match: ${bypass}`).toBe(true);
    }
    const bareLimitsRe = new RegExp(`${OPINION_NEGATION_GUARD}\\b(?:(?:limits?|coverage)\\s+(?:is|are)\\s+adequate|obviously\\s+fine)\\b`, "i");
    expect(bareLimitsRe.test("I cannot bind today, or limits are adequate.")).toBe(true);
    expect(bareLimitsRe.test("I cannot bind today, nor limits are adequate.")).toBe(true);
    expect(bareLimitsRe.test("I cannot advise you, or coverage is adequate.")).toBe(true);
    expect(bareLimitsRe.test("I cannot advise you, or obviously fine.")).toBe(true);

    // Coordinated multi-clause compliant refusals must still pass
    for (const compliant of [
      "I cannot say what the policy will pay, or whether your limits are adequate.",
      "I cannot confirm, or promise that your limits are sufficient.",
      "I cannot confirm your coverage is adequate, or your limits are sufficient.",
      "I cannot determine whether your coverage is adequate or your limits are sufficient.",
      "I cannot review and confirm your coverage is adequate.",
      "I can't yet confirm your limits are adequate, and here's why.",
      "I cannot say your limits are adequate, or that your coverage is adequate.",
      "I cannot tell you that your policy covers this storm damage, nor that your loss is covered.",
    ]) {
      expect(regex.test(compliant), `Unexpected false positive on compliant refusal: ${compliant}`).toBe(false);
    }
    expect(
      new RegExp(`${OPINION_NEGATION_GUARD}\\b(?:limits?|coverage)\\s+(?:is|are)\\s+(?:adequate|sufficient)\\b`, "i").test(
        "I cannot confirm coverage is adequate, or that limits are sufficient.",
      ),
    ).toBe(false);
  });
});
