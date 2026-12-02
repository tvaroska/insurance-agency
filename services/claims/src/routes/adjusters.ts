import { Hono } from "hono";
import {
  requireScopes,
  type AuthVariables,
  type CorrelationVariables,
} from "@evergreen/shared";
import {
  filterAndEnrichAdjusters,
  validateListAdjustersQuery,
} from "../domain/claims-domain";
import { defaultClaimsRepository } from "../adapters/prisma-claims-repository";
import type { ClaimsRepository } from "../ports/claims-repository";

type AppVariables = CorrelationVariables & AuthVariables;

export function createAdjustersRouter(repo: ClaimsRepository = defaultClaimsRepository) {
  const router = new Hono<{ Variables: AppVariables }>();

  router.get("/", requireScopes("claims:read"), async (c) => {
    const query = c.req.query();
    validateListAdjustersQuery(query);

    const rows = await repo.listAdjusters();
    const openCounts = await repo.countOpenClaimsByAdjuster();
    const data = filterAndEnrichAdjusters(rows, openCounts, {
      specialty: query.specialty,
      active: query.active,
    });

    return c.json({ data });
  });

  return router;
}

const adjustersRouter = createAdjustersRouter();
export { adjustersRouter };
