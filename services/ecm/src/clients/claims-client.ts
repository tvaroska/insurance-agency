import { HTTPException } from "hono/http-exception";
import {
  createErrorResponse,
  encodeSafeResourceSegment,
  getInternalRequestHeaders,
  notFoundError,
} from "@evergreen/shared";

function getClaimsBaseUrl(): string {
  return (
    process.env.CLAIMS_BASE_URL ||
    process.env.CLAIMS_URL ||
    "http://localhost:3007"
  ).replace(/\/+$/, "");
}

export interface ClaimDetail {
  claim_id: string;
  policy_id: string;
  client_id: string;
  claim_type: string;
  status: string;
  loss_date: string;
  reported_date: string;
  loss_description: string;
  loss_location: string | null;
  reserve_amount: number | null;
  settlement_amount: number | null;
  adjuster: {
    adjuster_id: string;
    first_name: string;
    last_name: string;
    email: string;
    phone: string | null;
    specialty: string;
  } | null;
}

export async function fetchClaim(claimId: string, authToken: string): Promise<ClaimDetail> {
  const safeClaimId = encodeSafeResourceSegment("claim_id", claimId);
  const res = await fetch(`${getClaimsBaseUrl()}/v1/claims/${safeClaimId}`, {
    headers: { Authorization: authToken, ...getInternalRequestHeaders() },
  });
  if (res.status === 404) {
    throw notFoundError("claim");
  }
  if (!res.ok) {
    const body = createErrorResponse("INTERNAL_ERROR", `Claims lookup failed (${res.status}).`);
    throw new HTTPException(502, {
      message: body.message,
      res: new Response(JSON.stringify(body), {
        status: 502,
        headers: { "Content-Type": "application/json" },
      }),
    });
  }
  return res.json();
}
