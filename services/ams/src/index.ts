import { Hono } from "hono";
import {
  correlationId,
  requestLogger,
  jwtAuth,
  errorHandler,
  oauthTokenEndpoint,
  chaosMiddleware,
  createSimRouter,
  createRequestLog,
  createErrorResponse,
  type CorrelationVariables,
  type AuthVariables,
} from "@evergreen/shared";
import { prisma } from "./prisma";
import { clearPinnedPolicyStates } from "./policy-state-pin";
import { seedDatabase } from "./seed";

type AppVariables = CorrelationVariables & AuthVariables;

const app = new Hono<{ Variables: AppVariables }>();
const requestLog = createRequestLog({ serviceName: "ams", port: 3000 });

// ── Global middleware ────────────────────────────────────────────────
app.use("*", correlationId);
app.use("*", requestLogger);
app.use("*", requestLog.middleware);
app.use("*", chaosMiddleware());
app.onError(errorHandler);

// ── Health check (no auth required) ──────────────────────────────────
app.get("/health", (c) =>
  c.json({ status: "ok", service: "ams", timestamp: new Date().toISOString() }),
);

// ── Simulation control plane ─────────────────────────────────────────
app.route(
  "/sim",
  createSimRouter({
    serviceName: "ams",
    prisma,
    tables: [
      { name: "clients", delegate: "client", orderBy: "id" },
      { name: "policies", delegate: "policy", orderBy: "policy_id" },
      { name: "coverages", delegate: "coverage", orderBy: "id" },
      { name: "endorsements", delegate: "endorsement", orderBy: "endorsement_id" },
      { name: "commissions", delegate: "commission", orderBy: "commission_id" },
      { name: "tasks", delegate: "task", orderBy: "id" },
      { name: "escalations", delegate: "escalation", orderBy: "escalation_id" },
      { name: "escalation_events", delegate: "escalationEvent", orderBy: "id" },
    ],
    onTimeTravel: async (_days, simulatedNow) => {
      const isoDate = simulatedNow.toISOString().slice(0, 10);
      const isoNow = simulatedNow.toISOString();
      const expiredPolicies = await prisma.policy.updateMany({
        where: { status: "active", expiration_date: { lt: isoDate } },
        data: { status: "expired", updated_at: isoNow },
      });
      const appliedEndorsements = await prisma.endorsement.updateMany({
        where: { status: "pending_review", effective_date: { lte: isoDate } },
        data: { status: "applied", updated_at: isoNow },
      });
      return {
        policies_expired: expiredPolicies.count,
        endorsements_applied: appliedEndorsements.count,
      };
    },
    onReset: async (seedMode) => {
      resetWorkbenchState();
      clearPinnedPolicyStates();
      await seedDatabase(seedMode);
    },
  }),
);
app.route("/sim", requestLog.router);

// ── OAuth token endpoint (no auth required) ─────────────────────────
app.route("/", oauthTokenEndpoint());

// ── Executive Operations & Governance Workbench (disabled in strict eval mode) ──
import { workbenchRouter, resetWorkbenchState } from "./routes/workbench";
app.use("*", async (c, next) => {
  const path = c.req.path;
  if (
    (path === "/" || path.startsWith("/workbench")) &&
    (process.env.MODALITY_MODE || "permissive").toLowerCase() === "strict" &&
    process.env.ENABLE_SHOWCASE_WORKBENCH !== "1"
  ) {
    return c.json(
      createErrorResponse(
        "MODALITY_VIOLATION",
        "Executive Workbench routes are disabled when MODALITY_MODE=strict to preserve benchmark isolation.",
      ),
      403,
    );
  }
  await next();
});
app.route("/", workbenchRouter);

// ── Authenticated routes ─────────────────────────────────────────────
const api = new Hono<{ Variables: AppVariables }>();
api.use("*", jwtAuth);

// Route groups
import { clientsRouter } from "./routes/clients";
import { policiesRouter } from "./routes/policies";
import { accountingRouter } from "./routes/accounting";
import { tasksRouter } from "./routes/tasks";
import { escalationsRouter } from "./routes/escalations";
api.route("/clients", clientsRouter);
api.route("/policies", policiesRouter);
api.route("/accounting", accountingRouter);
api.route("/tasks", tasksRouter);
api.route("/escalations", escalationsRouter);

app.route("/v1", api);

// ── Start server ─────────────────────────────────────────────────────
const port = parseInt(process.env.PORT || "3000", 10);
if (import.meta.main) {
  console.log(`AMS service listening on port ${port}`);
}

export { app, seedDatabase };
export default {
  port,
  fetch: app.fetch,
};
