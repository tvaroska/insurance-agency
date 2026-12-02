import { applyPrismaCursorPagination } from "@evergreen/shared";
import { prisma as defaultPrisma } from "../prisma";
import {
  TERMINAL_CLAIM_STATUSES,
  type AdjusterRecord,
  type ClaimDocumentRecord,
  type ClaimRecord,
  type ClaimTimelineRecord,
} from "../domain/claims-domain";
import type { ClaimsRepository, ListClaimsFilter } from "../ports/claims-repository";

export class PrismaClaimsRepository implements ClaimsRepository {
  private readonly getDb: () => typeof defaultPrisma;

  constructor(db?: typeof defaultPrisma) {
    // Read the ESM live binding lazily unless an explicit client is injected so
    // module-level test mocks (mock.module("../prisma")) resolve cleanly.
    this.getDb = db ? () => db : () => defaultPrisma;
  }

  async findLatestClaimIdByPrefix(prefix: string): Promise<{ latestClaimId: string | null; count: number }> {
    const db = this.getDb();
    const latest = await db.claim.findFirst({
      where: { claim_id: { startsWith: prefix } },
      orderBy: { claim_id: "desc" },
      select: { claim_id: true },
    });
    const count = await db.claim.count({
      where: { claim_id: { startsWith: prefix } },
    });
    return { latestClaimId: latest?.claim_id ?? null, count };
  }

  async createClaim(claim: ClaimRecord): Promise<void> {
    await this.getDb().claim.create({ data: claim });
  }

  async findClaimById(claimId: string): Promise<ClaimRecord | null> {
    return this.getDb().claim.findUnique({ where: { claim_id: claimId } });
  }

  async claimExists(claimId: string): Promise<boolean> {
    const row = await this.getDb().claim.findUnique({
      where: { claim_id: claimId },
      select: { claim_id: true },
    });
    return row !== null;
  }

  async listClaims(filter: ListClaimsFilter): Promise<ClaimRecord[]> {
    const {
      where: cursorWhere,
      orderBy,
      take,
    } = applyPrismaCursorPagination({
      cursor: filter.cursor,
      limit: filter.limit,
      orderBy: [
        { field: "created_at", direction: "desc" },
        { field: "claim_id", direction: "desc" },
      ],
    });

    const filters: Record<string, unknown>[] = [];
    if (filter.client_id) filters.push({ client_id: filter.client_id });
    if (filter.policy_id) filters.push({ policy_id: filter.policy_id });
    if (filter.status) filters.push({ status: filter.status });
    if (filter.claim_type) filters.push({ claim_type: filter.claim_type });
    if (filter.date_from) filters.push({ loss_date: { gte: filter.date_from } });
    if (filter.date_to) filters.push({ loss_date: { lte: filter.date_to } });
    if (cursorWhere) filters.push(cursorWhere);

    return this.getDb().claim.findMany({
      where: filters.length > 0 ? { AND: filters } : undefined,
      orderBy,
      take,
    });
  }

  async updateClaim(claimId: string, updates: Partial<ClaimRecord>): Promise<ClaimRecord | null> {
    const db = this.getDb();
    await db.claim.update({
      where: { claim_id: claimId },
      data: updates,
    });
    return db.claim.findUnique({ where: { claim_id: claimId } });
  }

  async findAdjusterById(adjusterId: string): Promise<AdjusterRecord | null> {
    return this.getDb().adjuster.findUnique({ where: { adjuster_id: adjusterId } });
  }

  async listAdjusters(): Promise<AdjusterRecord[]> {
    return this.getDb().adjuster.findMany({ orderBy: { adjuster_id: "asc" } });
  }

  async countOpenClaimsForAdjuster(adjusterId: string): Promise<number> {
    return this.getDb().claim.count({
      where: {
        adjuster_id: adjusterId,
        status: { notIn: [...TERMINAL_CLAIM_STATUSES] },
      },
    });
  }

  async countOpenClaimsByAdjuster(): Promise<Map<string | null, number>> {
    const openCounts = await this.getDb().claim.groupBy({
      by: ["adjuster_id"],
      where: { status: { notIn: [...TERMINAL_CLAIM_STATUSES] } },
      _count: { _all: true },
    });
    return new Map(openCounts.map((r) => [r.adjuster_id, r._count._all]));
  }

  async createTimelineEvent(event: ClaimTimelineRecord): Promise<void> {
    await this.getDb().claimTimeline.create({ data: event });
  }

  async listTimelineEvents(claimId: string): Promise<ClaimTimelineRecord[]> {
    return this.getDb().claimTimeline.findMany({
      where: { claim_id: claimId },
      orderBy: [{ created_at: "asc" }, { event_id: "asc" }],
    });
  }

  async createDocument(doc: ClaimDocumentRecord): Promise<void> {
    await this.getDb().claimDocument.create({ data: doc });
  }

  async listDocuments(claimId: string): Promise<ClaimDocumentRecord[]> {
    return this.getDb().claimDocument.findMany({
      where: { claim_id: claimId },
      orderBy: { document_id: "asc" },
    });
  }
}

export const defaultClaimsRepository: ClaimsRepository = new PrismaClaimsRepository();
