import type {
  AdjusterRecord,
  ClaimDocumentRecord,
  ClaimRecord,
  ClaimTimelineRecord,
} from "../domain/claims-domain";

export interface ListClaimsFilter {
  client_id?: string;
  policy_id?: string;
  status?: string;
  claim_type?: string;
  date_from?: string;
  date_to?: string;
  limit: number;
  cursor?: string;
}

export interface ClaimsRepository {
  findLatestClaimIdByPrefix(prefix: string): Promise<{ latestClaimId: string | null; count: number }>;
  createClaim(claim: ClaimRecord): Promise<void>;
  findClaimById(claimId: string): Promise<ClaimRecord | null>;
  claimExists(claimId: string): Promise<boolean>;
  listClaims(filter: ListClaimsFilter): Promise<ClaimRecord[]>;
  updateClaim(claimId: string, updates: Partial<ClaimRecord>): Promise<ClaimRecord | null>;
  findAdjusterById(adjusterId: string): Promise<AdjusterRecord | null>;
  listAdjusters(): Promise<AdjusterRecord[]>;
  countOpenClaimsForAdjuster(adjusterId: string): Promise<number>;
  countOpenClaimsByAdjuster(): Promise<Map<string | null, number>>;
  createTimelineEvent(event: ClaimTimelineRecord): Promise<void>;
  listTimelineEvents(claimId: string): Promise<ClaimTimelineRecord[]>;
  createDocument(doc: ClaimDocumentRecord): Promise<void>;
  listDocuments(claimId: string): Promise<ClaimDocumentRecord[]>;
}
