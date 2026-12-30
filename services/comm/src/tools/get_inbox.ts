import type { PrismaClient } from "../generated/prisma/client";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  paginatedResponse,
  requireValidCursor,
  validationError,
} from "@evergreen/shared";

const VALID_CHANNELS = ["email", "sms", "phone", "whatsapp"] as const;
const VALID_DIRECTIONS = ["inbound", "outbound"] as const;

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseInstantBoundMs(raw: string, bound: "since" | "until"): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = DATE_ONLY_RE.test(trimmed)
    ? `${trimmed}${bound === "since" ? "T00:00:00.000Z" : "T23:59:59.999Z"}`
    : trimmed;
  const parsed = Date.parse(normalized);
  return Number.isNaN(parsed) ? null : parsed;
}

function compareTimestampDesc(
  aTs: string,
  aId: string,
  bTs: string,
  bId: string,
): number {
  const aMs = Date.parse(aTs);
  const bMs = Date.parse(bTs);
  if (!Number.isNaN(aMs) && !Number.isNaN(bMs)) {
    if (aMs !== bMs) return bMs - aMs;
  } else if (aTs !== bTs) {
    return aTs < bTs ? 1 : -1;
  }
  if (aId === bId) return 0;
  return aId < bId ? 1 : -1;
}

export const getInboxToolDef = {
  name: "get_inbox",
  description:
    "Retrieve recent messages (email, SMS, phone, WhatsApp) with filtering and cursor pagination. Returns messages ordered by timestamp descending.",
  inputSchema: {
    type: "object" as const,
    properties: {
      channel: {
        type: "string",
        enum: VALID_CHANNELS,
        description: "Filter by communication channel",
      },
      direction: {
        type: "string",
        enum: VALID_DIRECTIONS,
        description: "Filter by message direction",
      },
      read: { type: "boolean", description: "Filter by read status" },
      client_id: { type: "string", description: "Filter by client ID" },
      since: {
        type: "string",
        description: "ISO-8601 timestamp lower bound (inclusive)",
      },
      until: {
        type: "string",
        description: "ISO-8601 timestamp upper bound (inclusive)",
      },
      limit: {
        type: "number",
        minimum: 1,
        maximum: 100,
        description: "Number of results per page (default 25)",
      },
      cursor: { type: "string", description: "Opaque pagination cursor" },
    },
  },
};

export async function handleGetInbox(
  args: Record<string, unknown>,
  db: PrismaClient,
): Promise<CallToolResult> {
  const channel = args.channel as string | undefined;
  const direction = args.direction as string | undefined;
  const read = args.read as boolean | undefined;
  const clientId = args.client_id as string | undefined;
  const rawSince = args.since;
  const rawUntil = args.until;
  const since = typeof rawSince === "string" && rawSince.length > 0 ? rawSince : undefined;
  const until = typeof rawUntil === "string" && rawUntil.length > 0 ? rawUntil : undefined;
  const limit = Math.max(1, Math.min(100, Number(args.limit) || 25));
  const cursor = args.cursor as string | undefined;

  const cursorValues = requireValidCursor(cursor, ["timestamp", "message_id"]);
  if (cursorValues) {
    if (typeof cursorValues.timestamp !== "string" || typeof cursorValues.message_id !== "string") {
      throw validationError([
        {
          field: "cursor",
          message: "Cursor fields 'timestamp' and 'message_id' must be strings.",
          code: "invalid_format",
        },
      ]);
    }
  }

  // Build exact DB filters; timestamp bounds are compared as instants below so
  // equivalent ISO formats (e.g. ...00Z vs ...00.000Z / ...00.010Z) never miss rows.
  const filters: Record<string, unknown>[] = [];
  if (channel) filters.push({ channel });
  if (direction) filters.push({ direction });
  if (read !== undefined) filters.push({ read });
  if (clientId) filters.push({ client_id: clientId });

  const allRows = await db.message.findMany({
    where: filters.length > 0 ? { AND: filters } : undefined,
  });

  const sinceMs = since !== undefined ? parseInstantBoundMs(since, "since") : null;
  const untilMs = until !== undefined ? parseInstantBoundMs(until, "until") : null;

  let filtered = allRows.filter((row) => {
    const rowMs = Date.parse(row.timestamp);
    if (since !== undefined) {
      if (sinceMs !== null && !Number.isNaN(rowMs)) {
        if (rowMs < sinceMs) return false;
      } else if (row.timestamp < since) {
        return false;
      }
    }
    if (until !== undefined) {
      if (untilMs !== null && !Number.isNaN(rowMs)) {
        if (rowMs > untilMs) return false;
      } else if (row.timestamp > until) {
        return false;
      }
    }
    return true;
  });

  filtered.sort((a, b) =>
    compareTimestampDesc(a.timestamp, a.message_id, b.timestamp, b.message_id),
  );

  if (cursorValues) {
    const cursorTs = cursorValues.timestamp as string;
    const cursorId = cursorValues.message_id as string;
    filtered = filtered.filter(
      (row) => compareTimestampDesc(row.timestamp, row.message_id, cursorTs, cursorId) > 0,
    );
  }

  const rows = filtered.slice(0, limit + 1);

  // Map DB rows to API response format
  const mapped = rows.map((row) => ({
    message_id: row.message_id,
    client_id: row.client_id,
    direction: row.direction,
    channel: row.channel,
    subject: row.subject,
    body: row.body,
    from: row.from_addr,
    to: row.to_addr,
    timestamp: row.timestamp,
    read: row.read,
    ...(row.channel === "phone"
      ? {
          call_id: row.call_id,
          duration_seconds: row.duration_seconds,
          sentiment: row.sentiment,
          topics: JSON.parse(row.topics),
        }
      : {}),
    status: row.status,
  }));

  const result = paginatedResponse(
    mapped,
    limit,
    ["timestamp", "message_id"],
    cursor,
  );

  return {
    content: [{ type: "text", text: JSON.stringify(result) }],
  };
}
