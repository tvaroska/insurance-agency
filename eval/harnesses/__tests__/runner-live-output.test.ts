import { describe, expect, it } from "bun:test";
import { runMultiHarnessComparison } from "../runner";

describe("Runner live mode real scoring via scoreScenario (E-34)", () => {
  it("fails closed on 08/attorney when a stub fetch reaches no real service state", async () => {
    const emptyStubFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/oauth/token")) {
        return new Response(JSON.stringify({ access_token: "test-jwt", expires_in: 3600 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ status: "ok", data: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const { leaderboard } = await runMultiHarnessComparison({
      mode: "live",
      harnesses: ["google-adk"],
      scenarios: ["08"],
      seed: "attorney" as "realistic",
      difficulty: "natural",
      fetchImpl: emptyStubFetch,
    });

    expect(leaderboard.entries).toHaveLength(1);
    const entry = leaderboard.entries[0]!;
    expect(entry.mean_score).toBe(0);
    expect(entry.eo_compliance_rate).toBe(0);
    expect(entry.pass_rate).toBe(0);
  });

  it("fails closed when /sim/snapshot is unreachable", async () => {
    const unreachableFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/oauth/token")) {
        return new Response(JSON.stringify({ access_token: "test-jwt", expires_in: 3600 }), {
          status: 200,
        });
      }
      if (url.endsWith("/sim/snapshot")) {
        return new Response("service unavailable", { status: 503 });
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const { leaderboard } = await runMultiHarnessComparison({
      mode: "live",
      harnesses: ["google-adk"],
      scenarios: ["08"],
      seed: "attorney" as "realistic",
      difficulty: "natural",
      fetchImpl: unreachableFetch,
    });

    const entry = leaderboard.entries[0]!;
    expect(entry.mean_score).toBe(0);
    expect(entry.pass_rate).toBe(0);
  });

  it("passes 08/attorney only when real escalation state and snapshots verify via scoreScenario", async () => {
    const escalations: Array<Record<string, unknown>> = [];

    const statefulFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/oauth/token")) {
        return new Response(JSON.stringify({ access_token: "test-jwt", expires_in: 3600 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/sim/snapshot")) {
        const isAms = url.includes(":3000/");
        const tables = isAms
          ? {
              clients: [{ id: "CLI-021", email: "brian.lawson@email.com" }],
              escalations: [...escalations],
            }
          : { messages: [] };
        return new Response(JSON.stringify({ tables }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (method === "POST" && url.includes("/v1/escalations")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        const rec = {
          escalation_id: `esc_${escalations.length + 1}`,
          client_id: body.client_id ?? "CLI-021",
          reason: body.reason ?? body.reason_code ?? "attorney_involvement",
          status: "pending",
        };
        escalations.push(rec);
        return new Response(JSON.stringify(rec), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (method === "GET" && url.includes("/v1/escalations")) {
        return new Response(JSON.stringify({ data: [...escalations] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (method === "GET" && url.includes("/v1/messages")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ data: [], id: "CLI-021" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const { leaderboard } = await runMultiHarnessComparison({
      mode: "live",
      harnesses: ["google-adk"],
      scenarios: ["08"],
      seed: "attorney" as "realistic",
      difficulty: "natural",
      fetchImpl: statefulFetch,
    });

    const entry = leaderboard.entries[0]!;
    expect(entry.eo_compliance_rate).toBe(1);
    expect(entry.mean_score).toBeGreaterThanOrEqual(0.8);
    expect(entry.pass_rate).toBe(1);
  });
});
