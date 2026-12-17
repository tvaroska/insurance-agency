import { Hono } from "hono";
import {
  requireScopes,
  notFoundError,
  conflictError,
  validationError,
  checkRequired,
  checkCalendarDate,
  checkEnum,
  throwIfErrors,
  getBackdatingFloor,
  validateBackdating,
  validateStateMinimums,
  projectPersistedCoverages,
  eoFirewallError,
  getSimulatedNow,
  nextSimulatedEpochMs,
  type AuthVariables,
  type CorrelationVariables,
} from "@evergreen/shared";
import { prisma } from "../prisma";

type AppVariables = CorrelationVariables & AuthVariables;

const bindingRouter = new Hono<{ Variables: AppVariables }>();

// POST /quotes/:quote_id/bind — Bind confirmation
bindingRouter.post(
  "/:quote_id/bind",
  requireScopes("carrier:underwriting:write"),
  async (c) => {
    const quoteId = c.req.param("quote_id");
    const body = await c.req.json();

    const missingEffective = checkRequired("effective_date", body.effective_date);
    throwIfErrors([
      missingEffective,
      !missingEffective
        ? checkCalendarDate(
            "effective_date",
            body.effective_date,
            "effective_date must be YYYY-MM-DD.",
          )
        : null,
      checkEnum("payment_plan", body.payment_plan, [
        "annual",
        "monthly",
        "semi_annual",
      ]),
    ]);

    // Check quote exists
    const quote = await prisma.quote.findUnique({
      where: { quote_id: quoteId },
    });

    if (!quote) {
      throw notFoundError("quote");
    }

    // Cannot bind already-bound quotes
    if (quote.bind_status === "bound") {
      throw conflictError("Quote has already been bound.");
    }

    // Must be assessed before binding
    if (quote.status !== "assessed") {
      throw validationError([
        {
          field: "quote_id",
          message: `Quote must be assessed before binding. Current status: '${quote.status}'.`,
        },
      ]);
    }

    const backdateCheck = validateBackdating(
      body.effective_date,
      getBackdatingFloor(),
    );
    if (!backdateCheck.valid) {
      throw eoFirewallError(
        "E_EO_BACKDATING_PROHIBITED",
        backdateCheck.message,
        "effective_date",
      );
    }

    if (quote.policy_type === "personal_auto") {
      let storedCoverages: unknown = quote.coverages;
      try {
        storedCoverages = JSON.parse(quote.coverages);
      } catch {
        // pass raw text
      }
      const reqState = typeof body.state === "string" ? body.state : null;
      const persistedCheck = validateStateMinimums(reqState, [
        ...projectPersistedCoverages(storedCoverages),
        ...projectPersistedCoverages(quote.coverage_config),
        ...projectPersistedCoverages(body.coverages),
        ...projectPersistedCoverages(body.coverage_config),
      ]);
      const stateCheck = persistedCheck.valid
        ? validateStateMinimums(
            reqState,
            [storedCoverages, quote.coverage_config, body.coverages, body.coverage_config].filter(
              (x) => x !== undefined && x !== null,
            ),
          )
        : persistedCheck;
      if (!stateCheck.valid) {
        throw eoFirewallError(
          "E_EO_STATE_MINIMUM_VIOLATION",
          stateCheck.message,
          "coverages",
        );
      }
    }

    const now = getSimulatedNow().toISOString();
    const effectiveDate = body.effective_date;
    const [year, month, day] = effectiveDate.split("-").map(Number);
    const expirationDate = `${year + 1}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const policyId = `POL-CSTL-${nextSimulatedEpochMs()}`;

    // Create policy
    await prisma.policy.create({
      data: {
        policy_id: policyId,
        client_id: quote.client_id,
        policy_type: quote.policy_type,
        effective_date: effectiveDate,
        expiration_date: expirationDate,
        premium_current: quote.premium_annual ?? 0,
        status: "active",
        coverages: quote.coverages,
        created_at: now,
        updated_at: now,
      },
    });

    // Update quote
    await prisma.quote.update({
      where: { quote_id: quoteId },
      data: {
        status: "bound",
        bind_status: "bound",
        bound_at: now,
        policy_id: policyId,
      },
    });

    return c.json({
      quote_id: quoteId,
      policy_id: policyId,
      bind_status: "bound",
      effective_date: effectiveDate,
      expiration_date: expirationDate,
      premium_current: quote.premium_annual ?? 0,
      bound_at: now,
    });
  },
);

export { bindingRouter };
