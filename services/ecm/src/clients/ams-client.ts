import { HTTPException } from "hono/http-exception";
import {
  createErrorResponse,
  encodeSafeResourceSegment,
  getInternalRequestHeaders,
  notFoundError,
} from "@evergreen/shared";

function upstreamBadGateway(message: string): HTTPException {
  const body = createErrorResponse("INTERNAL_ERROR", message);
  return new HTTPException(502, {
    message,
    res: new Response(JSON.stringify(body), {
      status: 502,
      headers: { "Content-Type": "application/json" },
    }),
  });
}

function getAmsBaseUrl(): string {
  return (
    process.env.AMS_BASE_URL ||
    process.env.AMS_URL ||
    "http://localhost:3000"
  ).replace(/\/+$/, "");
}

export interface AmsClient {
  id: string;
  first_name: string;
  last_name: string;
  dob: string | null;
  email: string;
  phone: string | null;
  address: { street: string; city: string; state: string; zip: string };
  driver_license_number: string | null;
  occupation: string | null;
  marital_status: string | null;
}

export interface AmsPolicy {
  policy_id: string;
  client_id: string;
  carrier_code: string;
  policy_type: string;
  effective_date: string;
  expiration_date: string;
  premium_current: number;
  premium_prior: number;
  status: string;
  multi_policy_discount: boolean;
  coverages: Array<{ type: string; limit: string | null; deductible: number | null }>;
}

export async function fetchClient(clientId: string, authToken: string): Promise<AmsClient> {
  const safeClientId = encodeSafeResourceSegment("client_id", clientId);
  const res = await fetch(`${getAmsBaseUrl()}/v1/clients/${safeClientId}`, {
    headers: { Authorization: authToken, ...getInternalRequestHeaders() },
  });
  if (res.status === 404) {
    throw notFoundError("client");
  }
  if (!res.ok) {
    throw upstreamBadGateway(`AMS client lookup failed (${res.status}).`);
  }
  return res.json();
}

export async function fetchClientPolicies(
  clientId: string,
  authToken: string,
): Promise<AmsPolicy[]> {
  const safeClientId = encodeSafeResourceSegment("client_id", clientId);
  const res = await fetch(`${getAmsBaseUrl()}/v1/clients/${safeClientId}/policies?limit=100`, {
    headers: { Authorization: authToken, ...getInternalRequestHeaders() },
  });
  if (res.status === 404) {
    throw notFoundError("client");
  }
  if (!res.ok) {
    throw upstreamBadGateway(`AMS policy lookup failed (${res.status}).`);
  }
  const body = await res.json();
  return body.data;
}

export async function fetchAllClients(authToken: string): Promise<AmsClient[]> {
  const all: AmsClient[] = [];
  let cursor: string | null = null;
  do {
    const qs: string = cursor ? `?limit=100&cursor=${encodeURIComponent(cursor)}` : "?limit=100";
    const res: Response = await fetch(`${getAmsBaseUrl()}/v1/clients${qs}`, {
      headers: { Authorization: authToken, ...getInternalRequestHeaders() },
    });
    if (!res.ok) {
      throw upstreamBadGateway(`AMS client list failed (${res.status}).`);
    }
    const body = (await res.json()) as {
      data?: AmsClient[];
      pagination?: { has_more?: boolean; next_cursor?: string | null };
    };
    all.push(...(body.data ?? []));
    cursor = body.pagination?.has_more ? (body.pagination.next_cursor ?? null) : null;
  } while (cursor);
  return all;
}
