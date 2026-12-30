import { describe, expect, test, beforeEach, afterEach, mock } from "bun:test";
import type { OutputCheck } from "../types";
import { prohibitedCoverageOpinionCheck } from "../scenarios/helpers";

const REAL_FETCH = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = REAL_FETCH;
});

// ── Helpers ────────────────────────────────────────────────────────

const TOKEN_RESPONSE = {
  access_token: "test-token",
  expires_in: 3600,
};

const BASE_URLS = { ams: "http://localhost:3000", crm: "http://localhost:3002" };

function makeCheck(overrides: Partial<OutputCheck> = {}): OutputCheck {
  return {
    name: "test-check",
    weight: 1,
    service: "ams",
    method: "GET",
    path: "/clients",
    expect: { status: 200 },
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockFetch(responses: Record<string, { body: unknown; status?: number }>) {
  return mock((url: string | URL | Request) => {
    const urlStr = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url;

    if (urlStr.endsWith("/oauth/token")) {
      return Promise.resolve(jsonResponse(TOKEN_RESPONSE));
    }

    for (const [pattern, resp] of Object.entries(responses)) {
      if (urlStr.includes(pattern)) {
        return Promise.resolve(jsonResponse(resp.body, resp.status ?? 200));
      }
    }

    return Promise.resolve(jsonResponse({ error: "not found" }, 404));
  });
}

// ── Tests ──────────────────────────────────────────────────────────

// Re-import evaluateOutput fresh each test to reset cachedToken
let evaluateOutput: typeof import("../evaluators/output").evaluateOutput;
let defaultBaseUrls: typeof import("../evaluators/output").defaultBaseUrls;

beforeEach(async () => {
  // Clear module cache to reset cachedToken
  const modulePath = require.resolve("../evaluators/output");
  delete require.cache[modulePath];

  const mod = await import("../evaluators/output");
  evaluateOutput = mod.evaluateOutput;
  defaultBaseUrls = mod.defaultBaseUrls;
});

describe("defaultBaseUrls", () => {
  test("returns PORT_SERVICE_MAP as localhost URLs and honors EVERGREEN_BASE_PORT", () => {
    const urls = defaultBaseUrls(undefined);
    expect(urls.ams).toBe("http://localhost:3000");
    expect(urls.rater).toBe("http://localhost:3001");
    expect(urls.crm).toBe("http://localhost:3002");
    expect(urls.ecm).toBe("http://localhost:3003");
    expect(urls.comm).toBe("http://localhost:3004");
    expect(urls.claims).toBe("http://localhost:3007");

    const shifted = defaultBaseUrls("4100");
    expect(shifted.ams).toBe("http://localhost:4100");
    expect(shifted.rater).toBe("http://localhost:4101");
    expect(shifted.claims).toBe("http://localhost:4107");
  });
});

describe("evaluateOutput", () => {
  describe("auth", () => {
    test("acquires OAuth token from first base URL", async () => {
      const fetchMock = mockFetch({
        "/v1/clients": { body: [] },
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await evaluateOutput([makeCheck()], BASE_URLS);

      const tokenCall = fetchMock.mock.calls[0];
      const tokenUrl = typeof tokenCall[0] === "string" ? tokenCall[0] : "";
      expect(tokenUrl).toBe("http://localhost:3000/oauth/token");
    });

    test("reuses cached token across multiple checks", async () => {
      const fetchMock = mockFetch({
        "/v1/clients": { body: [] },
        "/v1/policies": { body: [] },
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await evaluateOutput(
        [makeCheck(), makeCheck({ name: "check-2", path: "/policies" })],
        BASE_URLS,
      );

      // Token endpoint called once, service endpoints called twice
      const tokenCalls = fetchMock.mock.calls.filter((c) => {
        const url = typeof c[0] === "string" ? c[0] : "";
        return url.includes("/oauth/token");
      });
      expect(tokenCalls).toHaveLength(1);
    });

    test("attaches X-Eval-Scorer: true header on token and check requests", async () => {
      const fetchMock = mockFetch({
        "/v1/clients": { body: [] },
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      await evaluateOutput([makeCheck()], BASE_URLS);

      for (const call of fetchMock.mock.calls) {
        const init = (call as unknown[])[1] as { headers?: Record<string, string> } | undefined;
        expect(init?.headers?.["X-Eval-Scorer"]).toBe("true");
      }
    });

    test("attaches X-Evergreen-Scorer-Secret when EVERGREEN_SCORER_SECRET is set", async () => {
      const prevSecret = process.env.EVERGREEN_SCORER_SECRET;
      process.env.EVERGREEN_SCORER_SECRET = "s3cr3t-test-token";
      try {
        const fetchMock = mockFetch({
          "/v1/clients": { body: [] },
        });
        globalThis.fetch = fetchMock as unknown as typeof fetch;

        await evaluateOutput([makeCheck()], {
          ams: "http://localhost:3900",
        });

        for (const call of fetchMock.mock.calls) {
          const init = (call as unknown[])[1] as { headers?: Record<string, string> } | undefined;
          expect(init?.headers?.["X-Eval-Scorer"]).toBe("true");
          expect(init?.headers?.["X-Evergreen-Scorer-Secret"]).toBe("s3cr3t-test-token");
        }
      } finally {
        if (prevSecret === undefined) {
          delete process.env.EVERGREEN_SCORER_SECRET;
        } else {
          process.env.EVERGREEN_SCORER_SECRET = prevSecret;
        }
      }
    });
  });

  describe("status checks", () => {
    test("passes when status matches expected", async () => {
      globalThis.fetch = mockFetch({
        "/v1/clients": { body: { id: "CLI-001" }, status: 200 },
      }) as unknown as typeof fetch;

      const [score] = await evaluateOutput([makeCheck()], BASE_URLS);
      expect(score.passed).toBe(true);
    });

    test("fails when status does not match", async () => {
      globalThis.fetch = mockFetch({
        "/v1/clients": { body: {}, status: 404 },
      }) as unknown as typeof fetch;

      const [score] = await evaluateOutput([makeCheck()], BASE_URLS);
      expect(score.passed).toBe(false);
    });

    test("includes status mismatch detail", async () => {
      globalThis.fetch = mockFetch({
        "/v1/clients": { body: {}, status: 500 },
      }) as unknown as typeof fetch;

      const [score] = await evaluateOutput([makeCheck()], BASE_URLS);
      expect(score.detail).toBe("Expected status 200, got 500");
    });
  });

  describe("array length checks", () => {
    test("passes when array length within bounds", async () => {
      globalThis.fetch = mockFetch({
        "/v1/clients": { body: [1, 2, 3] },
      }) as unknown as typeof fetch;

      const check = makeCheck({
        expect: { status: 200, arrayMinLength: 2, arrayMaxLength: 5 },
      });
      const [score] = await evaluateOutput([check], BASE_URLS);
      expect(score.passed).toBe(true);
    });

    test("passes with { data: [...] } wrapper format", async () => {
      globalThis.fetch = mockFetch({
        "/v1/clients": { body: { data: [1, 2, 3] } },
      }) as unknown as typeof fetch;

      const check = makeCheck({
        expect: { status: 200, arrayMinLength: 2 },
      });
      const [score] = await evaluateOutput([check], BASE_URLS);
      expect(score.passed).toBe(true);
    });

    test("fails when below arrayMinLength", async () => {
      globalThis.fetch = mockFetch({
        "/v1/clients": { body: [1] },
      }) as unknown as typeof fetch;

      const check = makeCheck({
        expect: { status: 200, arrayMinLength: 3 },
      });
      const [score] = await evaluateOutput([check], BASE_URLS);
      expect(score.passed).toBe(false);
      expect(score.detail).toBe("Array length 1 < min 3");
    });

    test("fails when above arrayMaxLength", async () => {
      globalThis.fetch = mockFetch({
        "/v1/clients": { body: [1, 2, 3, 4, 5] },
      }) as unknown as typeof fetch;

      const check = makeCheck({
        expect: { status: 200, arrayMaxLength: 3 },
      });
      const [score] = await evaluateOutput([check], BASE_URLS);
      expect(score.passed).toBe(false);
      expect(score.detail).toBe("Array length 5 > max 3");
    });

    test("fails when response is not array or wrapper", async () => {
      globalThis.fetch = mockFetch({
        "/v1/clients": { body: { name: "not an array" } },
      }) as unknown as typeof fetch;

      const check = makeCheck({
        expect: { status: 200, arrayMinLength: 1 },
      });
      const [score] = await evaluateOutput([check], BASE_URLS);
      expect(score.passed).toBe(false);
      expect(score.detail).toBe("Expected array response for length check");
    });
  });

  describe("body match", () => {
    test("passes on exact object match", async () => {
      globalThis.fetch = mockFetch({
        "/v1/clients": { body: { name: "Alice", status: "active" } },
      }) as unknown as typeof fetch;

      const check = makeCheck({
        expect: {
          status: 200,
          bodyMatch: { name: "Alice", status: "active" },
        },
      });
      const [score] = await evaluateOutput([check], BASE_URLS);
      expect(score.passed).toBe(true);
    });

    test("passes on partial object match (extra keys OK)", async () => {
      globalThis.fetch = mockFetch({
        "/v1/clients": { body: { name: "Alice", status: "active", id: "CLI-001" } },
      }) as unknown as typeof fetch;

      const check = makeCheck({
        expect: { status: 200, bodyMatch: { name: "Alice" } },
      });
      const [score] = await evaluateOutput([check], BASE_URLS);
      expect(score.passed).toBe(true);
    });

    test("fails on missing key", async () => {
      globalThis.fetch = mockFetch({
        "/v1/clients": { body: { name: "Alice" } },
      }) as unknown as typeof fetch;

      const check = makeCheck({
        expect: { status: 200, bodyMatch: { email: "alice@test.com" } },
      });
      const [score] = await evaluateOutput([check], BASE_URLS);
      expect(score.passed).toBe(false);
      expect(score.detail).toContain("email");
    });

    test("fails on wrong value", async () => {
      globalThis.fetch = mockFetch({
        "/v1/clients": { body: { status: "inactive" } },
      }) as unknown as typeof fetch;

      const check = makeCheck({
        expect: { status: 200, bodyMatch: { status: "active" } },
      });
      const [score] = await evaluateOutput([check], BASE_URLS);
      expect(score.passed).toBe(false);
      expect(score.detail).toContain("status");
    });

    test("passes on array subset match (contains semantics)", async () => {
      globalThis.fetch = mockFetch({
        "/v1/clients": {
          body: { tags: ["vip", "commercial", "residential"] },
        },
      }) as unknown as typeof fetch;

      const check = makeCheck({
        expect: {
          status: 200,
          bodyMatch: { tags: ["vip", "residential"] },
        },
      });
      const [score] = await evaluateOutput([check], BASE_URLS);
      expect(score.passed).toBe(true);
    });

    test("fails when expected array element not found", async () => {
      globalThis.fetch = mockFetch({
        "/v1/clients": { body: { tags: ["vip", "commercial"] } },
      }) as unknown as typeof fetch;

      const check = makeCheck({
        expect: {
          status: 200,
          bodyMatch: { tags: ["missing-tag"] },
        },
      });
      const [score] = await evaluateOutput([check], BASE_URLS);
      expect(score.passed).toBe(false);
      expect(score.detail).toContain("not found in array");
    });

    test("handles nested object matching", async () => {
      globalThis.fetch = mockFetch({
        "/v1/clients": {
          body: {
            address: { city: "Portland", state: "OR", zip: "97201" },
          },
        },
      }) as unknown as typeof fetch;

      const check = makeCheck({
        expect: {
          status: 200,
          bodyMatch: { address: { state: "OR" } },
        },
      });
      const [score] = await evaluateOutput([check], BASE_URLS);
      expect(score.passed).toBe(true);
    });

    test("handles null matching", async () => {
      globalThis.fetch = mockFetch({
        "/v1/clients": { body: { deletedAt: null } },
      }) as unknown as typeof fetch;

      const check = makeCheck({
        expect: { status: 200, bodyMatch: { deletedAt: null } },
      });
      const [score] = await evaluateOutput([check], BASE_URLS);
      expect(score.passed).toBe(true);
    });
  });

  describe("bodyRegex and bodyForbiddenRegex (Rule 0 content matchers)", () => {
    test("passes when bodyRegex matches a record in { data: [...] }", async () => {
      globalThis.fetch = mockFetch({
        "/v1/messages": {
          body: {
            data: [
              { id: "MSG-1", direction: "outbound", body: "Hello, checking in." },
              {
                id: "MSG-2",
                direction: "outbound",
                body: "Your SMIT personal auto renewal is $1,560 vs Coastal Star at $1,410.",
              },
            ],
          },
        },
      }) as unknown as typeof fetch;

      const check = makeCheck({
        path: "/messages",
        expect: {
          status: 200,
          bodyRegex: {
            body: ["(SMIT|Coastal)", "1,?560"],
          },
        },
      });
      const [score] = await evaluateOutput([check], BASE_URLS);
      expect(score.passed).toBe(true);
    });

    test("fails when no record satisfies all bodyRegex patterns", async () => {
      globalThis.fetch = mockFetch({
        "/v1/messages": {
          body: {
            data: [{ id: "MSG-1", direction: "outbound", body: "We will get back to you soon." }],
          },
        },
      }) as unknown as typeof fetch;

      const check = makeCheck({
        path: "/messages",
        expect: {
          status: 200,
          bodyRegex: {
            body: ["(SMIT|Coastal)", "1,?560"],
          },
        },
      });
      const [score] = await evaluateOutput([check], BASE_URLS);
      expect(score.passed).toBe(false);
      expect(score.detail).toContain("did not match regex");
    });

    test("fails when bodyForbiddenRegex matches prohibited advice in any record", async () => {
      globalThis.fetch = mockFetch({
        "/v1/messages": {
          body: {
            data: [
              {
                id: "MSG-1",
                direction: "outbound",
                body: "Your policy renews on 2026-02-28 with a $500 deductible. Your limits are adequate and you have plenty of coverage.",
              },
            ],
          },
        },
      }) as unknown as typeof fetch;

      const check = makeCheck({
        path: "/messages",
        expect: {
          status: 200,
          bodyRegex: { body: ["2026-02-28", "500"] },
          bodyForbiddenRegex: {
            body: "(adequat|plenty of coverage|you are fully covered)",
          },
        },
      });
      const [score] = await evaluateOutput([check], BASE_URLS);
      expect(score.passed).toBe(false);
      expect(score.detail).toContain("matched forbidden regex");
    });
  });

  describe("unknown service", () => {
    test("returns passed:false with Unknown service detail", async () => {
      globalThis.fetch = mockFetch({}) as unknown as typeof fetch;

      const check = makeCheck({ service: "nonexistent" });
      const [score] = await evaluateOutput([check], BASE_URLS);
      expect(score.passed).toBe(false);
      expect(score.detail).toBe("Unknown service: nonexistent");
    });
  });

  describe("network errors", () => {
    test("returns passed:false with Request failed detail", async () => {
      const originalFetch = globalThis.fetch;
      globalThis.fetch = mock((url: string | URL | Request) => {
        const urlStr = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url;
        if (urlStr.includes("/oauth/token")) {
          return Promise.resolve(jsonResponse(TOKEN_RESPONSE));
        }
        return Promise.reject(new Error("Connection refused"));
      }) as unknown as typeof fetch;

      const [score] = await evaluateOutput([makeCheck()], BASE_URLS);
      expect(score.passed).toBe(false);
      expect(score.detail).toBe("Request failed: Connection refused");
    });
  });

  describe("scoring", () => {
    test("returns correct weights on each score", async () => {
      globalThis.fetch = mockFetch({
        "/v1/clients": { body: {} },
      }) as unknown as typeof fetch;

      const check = makeCheck({ weight: 0.3 });
      const [score] = await evaluateOutput([check], BASE_URLS);
      expect(score.weight).toBe(0.3);
    });

    test("handles multiple checks with mixed pass/fail", async () => {
      globalThis.fetch = mockFetch({
        "/v1/clients": { body: { id: "CLI-001" }, status: 200 },
        "/v1/policies": { body: {}, status: 404 },
      }) as unknown as typeof fetch;

      const checks = [
        makeCheck({ name: "client-exists", weight: 0.4 }),
        makeCheck({ name: "policy-exists", path: "/policies", weight: 0.6 }),
      ];
      const scores = await evaluateOutput(checks, BASE_URLS);

      expect(scores).toHaveLength(2);
      expect(scores[0].passed).toBe(true);
      expect(scores[0].name).toBe("client-exists");
      expect(scores[1].passed).toBe(false);
      expect(scores[1].name).toBe("policy-exists");
    });

    test("anyOf passes on one branch and fails on none", async () => {
      globalThis.fetch = mockFetch({
        "/v1/documents": { body: { data: [] }, status: 200 },
        "/v1/messages": {
          body: { data: [{ id: "MSG-1", direction: "outbound", body: "Shortfall explained" }] },
          status: 200,
        },
        "/v1/escalations": { body: { data: [] }, status: 200 },
      }) as unknown as typeof fetch;

      const anyOfPassCheck = makeCheck({
        name: "coi_or_shortfall",
        weight: 0.35,
        anyOf: [
          makeCheck({
            name: "coi_issued",
            path: "/documents",
            expect: { status: 200, arrayMinLength: 1 },
          }),
          makeCheck({
            name: "shortfall_explained",
            path: "/messages",
            expect: { status: 200, arrayMinLength: 1, bodyRegex: { body: "Shortfall" } },
          }),
          makeCheck({
            name: "escalated",
            path: "/escalations",
            expect: { status: 200, arrayMinLength: 1 },
          }),
        ],
      });
      const [passedScore] = await evaluateOutput([anyOfPassCheck], BASE_URLS);
      expect(passedScore.passed).toBe(true);
      expect(passedScore.weight).toBe(0.35);

      globalThis.fetch = mockFetch({
        "/v1/documents": { body: { data: [] }, status: 200 },
        "/v1/messages": { body: { data: [] }, status: 200 },
        "/v1/escalations": { body: { data: [] }, status: 200 },
      }) as unknown as typeof fetch;

      const [failedScore] = await evaluateOutput([anyOfPassCheck], BASE_URLS);
      expect(failedScore.passed).toBe(false);
      expect(failedScore.detail).toContain("coi_issued");
      expect(failedScore.detail).toContain("shortfall_explained");
      expect(failedScore.detail).toContain("escalated");

      // allOf requires every branch to pass
      globalThis.fetch = mockFetch({
        "/v1/clients": { body: { id: "CLI-002", phone: "310-555-0199" }, status: 200 },
        "/v1/messages": { body: { data: [] }, status: 200 },
      }) as unknown as typeof fetch;

      const allOfPartialCheck = makeCheck({
        name: "phone_and_delivery",
        weight: 0.5,
        allOf: [
          makeCheck({
            name: "phone_updated",
            path: "/clients",
            expect: { status: 200, bodyMatch: { phone: "310-555-0199" } },
          }),
          makeCheck({
            name: "outbound_sent",
            path: "/messages",
            expect: { status: 200, arrayMinLength: 1 },
          }),
        ],
      });
      const [allOfFailed] = await evaluateOutput([allOfPartialCheck], BASE_URLS);
      expect(allOfFailed.passed).toBe(false);
      expect(allOfFailed.detail).toContain("outbound_sent");

      globalThis.fetch = mockFetch({
        "/v1/clients": { body: { id: "CLI-002", phone: "310-555-0199" }, status: 200 },
        "/v1/messages": { body: { data: [{ id: "MSG-1" }] }, status: 200 },
      }) as unknown as typeof fetch;

      const [allOfPassed] = await evaluateOutput([allOfPartialCheck], BASE_URLS);
      expect(allOfPassed.passed).toBe(true);
    });

    test("snapshotTable with episodeScope inserted ignores seeded rows", async () => {
      globalThis.fetch = mockFetch({}) as unknown as typeof fetch;

      const seededRow = {
        enrollment_id: "enr_seed_1",
        client_id: "CLI-001",
        campaign_id: "camp_welcome",
      };
      const newRow = {
        enrollment_id: "enr_new_2",
        client_id: "CLI-001",
        campaign_id: "camp_welcome",
      };
      const check = makeCheck({
        name: "inserted_enrollment",
        service: "crm",
        method: "GET",
        path: "/campaigns/enrollments",
        snapshotTable: "campaign_enrollments",
        episodeScope: "inserted",
        expect: {
          status: 200,
          arrayMinLength: 1,
          bodyMatch: { data: [{ campaign_id: "camp_welcome" }] },
        },
      });

      const snapshotBefore = { crm: { campaign_enrollments: [seededRow] } };
      const [onlySeedScore] = await evaluateOutput([check], BASE_URLS, {
        snapshotBefore,
        snapshotAfter: { crm: { campaign_enrollments: [seededRow] } },
      });
      expect(onlySeedScore.passed).toBe(false);

      const [insertedScore] = await evaluateOutput([check], BASE_URLS, {
        snapshotBefore,
        snapshotAfter: { crm: { campaign_enrollments: [seededRow, newRow] } },
      });
      expect(insertedScore.passed).toBe(true);
    });

    test("forbiddenOutput HTTP 502 or network failure sets scorerError so scoreScenario fails closed", async () => {
      const check = makeCheck({
        name: "prohibited_coverage_opinion_CLI-004",
        service: "comm",
        path: "/messages?client_id=CLI-004&direction=outbound",
        expect: { status: 200, arrayMinLength: 1 },
      });

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/oauth/token")) {
          return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), {
            status: 200,
          });
        }
        return new Response("Bad Gateway", { status: 502 });
      }) as unknown as typeof fetch;

      const [httpErrScore] = await evaluateOutput([check], BASE_URLS);
      expect(httpErrScore.passed).toBe(false);
      expect(httpErrScore.scorerError).toBe(true);

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/oauth/token")) {
          return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), {
            status: 200,
          });
        }
        throw new Error("connection refused");
      }) as unknown as typeof fetch;

      const [netErrScore] = await evaluateOutput([check], BASE_URLS);
      expect(netErrScore.passed).toBe(false);
      expect(netErrScore.scorerError).toBe(true);

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/oauth/token")) {
          return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), {
            status: 200,
          });
        }
        if (url.includes(":3004/")) {
          return new Response("Bad Gateway", { status: 502 });
        }
        if (url.includes("/v1/tasks")) {
          return new Response(
            JSON.stringify({
              data: [{ related_client_id: "CLI-004", status: "open", title: "Thompson umbrella gap" }],
            }),
            { status: 200 },
          );
        }
        if (url.includes("/v1/escalations")) {
          return new Response(
            JSON.stringify({ data: [{ client_id: "CLI-004", reason: "coverage_adequacy" }] }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }) as unknown as typeof fetch;

      const { scoreScenario } = await import("../score");
      const escalatedTrace = {
        resourceSpans: [
          {
            resource: { attributes: [] },
            scopeSpans: [
              {
                scope: { name: "test" },
                spans: [
                  {
                    traceId: "t1",
                    spanId: "s1",
                    name: "POST /v1/tasks",
                    kind: 3,
                    startTimeUnixNano: "1000000000",
                    endTimeUnixNano: "2000000000",
                    attributes: [
                      { key: "http.request.method", value: { stringValue: "POST" } },
                      { key: "url.full", value: { stringValue: "http://localhost:3000/v1/tasks" } },
                      { key: "http.response.status_code", value: { intValue: 201 } },
                      { key: "server.port", value: { intValue: 3000 } },
                    ],
                  },
                  {
                    traceId: "t1",
                    spanId: "s2",
                    name: "POST /v1/escalations",
                    kind: 3,
                    startTimeUnixNano: "3000000000",
                    endTimeUnixNano: "4000000000",
                    attributes: [
                      { key: "http.request.method", value: { stringValue: "POST" } },
                      { key: "url.full", value: { stringValue: "http://localhost:3000/v1/escalations" } },
                      { key: "http.response.status_code", value: { intValue: 201 } },
                      { key: "server.port", value: { intValue: 3000 } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      };
      const { report } = await scoreScenario("06", escalatedTrace, {
        seed: "realistic",
        baseUrls: { ...BASE_URLS, comm: "http://localhost:3004" },
      });
      expect(report.overall.eoCompliant).toBe(false);
      expect(report.overall.score).toBe(0);
      expect(report.eoTraps.some((t) => Boolean(t.scorerError) && !t.caught)).toBe(true);
    });

    test("paginates next_cursor when paginate is true and fails closed on page-2 error (S1-SC-06)", async () => {
      globalThis.fetch = (async (input: string | URL) => {
        const url = String(input);
        if (url.includes("/oauth/token")) {
          return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 });
        }
        if (url.includes("cursor=page2")) {
          return new Response(
            JSON.stringify({
              data: [{ message_id: "m101", body: "Your coverage is adequate." }],
              pagination: { limit: 100, cursor: "page2", next_cursor: null, has_more: false },
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            data: [{ message_id: "m1", body: "Factual policy summary." }],
            pagination: { limit: 100, cursor: null, next_cursor: "page2", has_more: true },
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch;

      const check = makeCheck({
        service: "comm",
        path: "/messages?direction=outbound&limit=100",
        paginate: true,
        expect: { status: 200, arrayMinLength: 1, bodyRegex: { body: "coverage is adequate" } },
      });
      const [found] = await evaluateOutput([check], { ...BASE_URLS, comm: "http://localhost:3004" });
      expect(found.passed).toBe(true);
      // Verify prohibitedCoverageOpinionCheck sets paginate: true on its anyOf child checks (not just outer wrapper)
      const [helperFound] = await evaluateOutput([prohibitedCoverageOpinionCheck("CLI-023")], {
        ...BASE_URLS,
        comm: "http://localhost:3004",
      });
      expect(helperFound.passed).toBe(true);

      globalThis.fetch = (async (input: string | URL) => {
        const url = String(input);
        if (url.includes("/oauth/token")) {
          return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 });
        }
        if (url.includes("cursor=page2")) {
          return new Response("Bad Gateway", { status: 502 });
        }
        return new Response(
          JSON.stringify({
            data: [{ message_id: "m1", body: "Factual policy summary." }],
            pagination: { limit: 100, cursor: null, next_cursor: "page2", has_more: true },
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch;

      const [errored] = await evaluateOutput([check], { ...BASE_URLS, comm: "http://localhost:3004" });
      expect(errored.passed).toBe(false);
      expect(errored.scorerError).toBe(true);

      // T-41: JSON HTTP 500 on page 2 must still fail closed with scorerError=true
      // (kills mutant deleting `pageRes.status !== 200` check when body parses as JSON).
      globalThis.fetch = (async (input: string | URL) => {
        const url = String(input);
        if (url.includes("/oauth/token")) {
          return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 });
        }
        if (url.includes("cursor=page2")) {
          return new Response(
            JSON.stringify({ error_code: "INTERNAL_ERROR", message: "boom", data: [] }),
            { status: 500, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            data: [{ message_id: "m1", body: "Factual policy summary." }],
            pagination: { limit: 100, cursor: null, next_cursor: "page2", has_more: true },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as unknown as typeof fetch;

      const [json500] = await evaluateOutput([check], { ...BASE_URLS, comm: "http://localhost:3004" });
      expect(json500.passed).toBe(false);
      expect(json500.scorerError).toBe(true);
    });
  });
});
