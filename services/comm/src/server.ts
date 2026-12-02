import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { PrismaClient } from "./generated/prisma/client";
import { getInboxToolDef, handleGetInbox } from "./tools/get_inbox";
import { sendMessageToolDef, handleSendMessage } from "./tools/send_message";
import {
  getTranscriptToolDef,
  handleGetTranscript,
} from "./tools/get_transcript";
import {
  manageWebhookToolDef,
  handleManageWebhook,
} from "./tools/manage_webhook";

export const MCP_TOOL_SCOPES: Record<string, string> = {
  get_inbox: "comm:messages:read",
  comm_list_inbox: "comm:messages:read",
  send_message: "comm:messages:send",
  comm_send_message: "comm:messages:send",
  get_transcript: "comm:calls:read",
  comm_get_transcript: "comm:calls:read",
  manage_webhook: "comm:webhooks:manage",
  comm_register_webhook: "comm:webhooks:manage",
};

function enforceScope(
  requiredScope: string,
  grantedScopes?: readonly string[],
) {
  if (grantedScopes === undefined) return null;
  if (grantedScopes.includes(requiredScope)) return null;
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({
          error_code: "FORBIDDEN",
          message: `Missing required scope(s): ${requiredScope}`,
        }),
      },
    ],
    isError: true,
  };
}

export function createServer(
  db: PrismaClient,
  grantedScopes?: readonly string[],
): McpServer {
  const server = new McpServer(
    { name: "evergreen-comm", version: "1.4.0" },
    { capabilities: { tools: {} } },
  );

  // MCP SDK 1.27+ requires Zod schemas for tool input validation
  for (const name of [getInboxToolDef.name, "comm_list_inbox"]) {
    server.registerTool(name, {
      description: getInboxToolDef.description,
      inputSchema: {
        channel: z.enum(["email", "sms", "phone", "whatsapp"]).optional().describe("Filter by communication channel"),
        direction: z.enum(["inbound", "outbound"]).optional().describe("Filter by message direction"),
        read: z.boolean().optional().describe("Filter by read status"),
        client_id: z.string().optional().describe("Filter by client ID"),
        since: z.string().optional().describe("ISO-8601 timestamp lower bound (inclusive)"),
        until: z.string().optional().describe("ISO-8601 timestamp upper bound (inclusive)"),
        limit: z.number().min(1).max(100).optional().describe("Number of results per page (default 25)"),
        cursor: z.string().optional().describe("Opaque pagination cursor"),
      },
    }, async (args) => {
      const denied = enforceScope("comm:messages:read", grantedScopes);
      if (denied) return denied;
      return handleGetInbox(args as Record<string, unknown>, db);
    });
  }

  for (const name of [sendMessageToolDef.name, "comm_send_message"]) {
    server.registerTool(name, {
      description: sendMessageToolDef.description,
      inputSchema: {
        to: z.string().describe("Recipient address (email or E.164 phone number)"),
        channel: z.enum(["email", "sms", "whatsapp"]).describe("Delivery channel"),
        subject: z.string().optional().describe("Subject line (required for email channel)"),
        body: z.string().describe("Message body text"),
        template_id: z.string().optional().describe("Optional template ID (tmpl_* format)"),
        client_id: z.string().optional().describe("Client ID to associate the message with"),
      },
    }, async (args) => {
      const denied = enforceScope("comm:messages:send", grantedScopes);
      if (denied) return denied;
      return handleSendMessage(args as Record<string, unknown>, db);
    });
  }

  for (const name of [getTranscriptToolDef.name, "comm_get_transcript"]) {
    server.registerTool(name, {
      description: getTranscriptToolDef.description,
      inputSchema: {
        call_id: z.string().describe("Call ID (e.g. CALL-001)"),
      },
    }, async (args) => {
      const denied = enforceScope("comm:calls:read", grantedScopes);
      if (denied) return denied;
      return handleGetTranscript(args as Record<string, unknown>, db);
    });
  }

  for (const name of [manageWebhookToolDef.name, "comm_register_webhook"]) {
    server.registerTool(name, {
      description: manageWebhookToolDef.description,
      inputSchema: {
        action: z.enum(["subscribe", "unsubscribe"]).describe("Action to perform"),
        url: z.string().optional().describe("HTTPS webhook endpoint (required for subscribe)"),
        events: z.array(z.string()).optional().describe("Event types to subscribe to (required for subscribe)"),
        webhook_id: z.string().optional().describe("Webhook ID (required for unsubscribe)"),
      },
    }, async (args) => {
      const denied = enforceScope("comm:webhooks:manage", grantedScopes);
      if (denied) return denied;
      return handleManageWebhook(args as Record<string, unknown>, db);
    });
  }

  return server;
}
