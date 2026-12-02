import { Database } from "bun:sqlite";
import { PrismaClient } from "../generated/prisma/client";
import {
  applyDataContractSchema,
  createTestPrismaClient,
  getTestDatabaseUrl,
  insertSqliteRow,
} from "@evergreen/shared";

export { getTestDatabaseUrl, insertSqliteRow };

export function createTables(sqlite: Database) {
  applyDataContractSchema(sqlite, "comm");
}

export function createTestPrisma() {
  return createTestPrismaClient(PrismaClient, "test-comm-", "comm");
}

export function createTestDb() {
  return createTestPrisma();
}

// ── Entity factories ──

const now = new Date().toISOString();

export function makeMessage(
  overrides: Record<string, any> = {},
) {
  return {
    message_id: `msg_${Math.random().toString(36).slice(2, 10)}`,
    client_id: "CLI-001",
    direction: "inbound" as const,
    channel: "email" as const,
    subject: "Test subject",
    body: "Test body",
    from_addr: "test@example.com",
    to_addr: "service@evergreen-ins.com",
    timestamp: now,
    read: false,
    call_id: null,
    duration_seconds: null,
    transcript: null,
    sentiment: null,
    topics: "[]",
    status: "delivered",
    template_id: null,
    attachments: "[]",
    ...overrides,
  };
}

export function makePhoneMessage(
  overrides: Record<string, any> = {},
) {
  return makeMessage({
    channel: "phone",
    call_id: `CALL-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
    duration_seconds: 300,
    transcript:
      "Agent: Thank you for calling. This is Amy speaking.\nCaller: Hi Amy, I have a question.",
    sentiment: "positive",
    topics: JSON.stringify(["general_inquiry"]),
    subject: null,
    body: null,
    from_addr: "caller",
    to_addr: "800-555-EVER",
    ...overrides,
  });
}

export function makeWebhook(
  overrides: Record<string, any> = {},
) {
  return {
    webhook_id: `whk_${Math.random().toString(36).slice(2, 10)}`,
    url: "https://example.com/webhook",
    events: JSON.stringify(["message.delivered"]),
    secret: "whsec_testsecret123",
    active: true,
    created_at: now,
    ...overrides,
  };
}
