import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { generateDevToken } from "@evergreen/shared";

let prevDataDir: string | undefined;
let prevModality: string | undefined;
let prevSecret: string | undefined;
let createdTmpDir: string | undefined;

let summitApp: { fetch: (req: Request) => Response | Promise<Response> };
let coastalApp: { fetch: (req: Request) => Response | Promise<Response> };

beforeAll(async () => {
  prevDataDir = process.env.EVERGREEN_DATA_DIR;
  prevModality = process.env.MODALITY_MODE;
  prevSecret = process.env.EVERGREEN_SCORER_SECRET;

  if (!process.env.EVERGREEN_DATA_DIR) {
    createdTmpDir = mkdtempSync(join(tmpdir(), "evergreen-int-portal-"));
    process.env.EVERGREEN_DATA_DIR = createdTmpDir;
  }
  process.env.MODALITY_MODE = "strict";
  process.env.EVERGREEN_SCORER_SECRET ??= "integration-portal-secret";

  const [summitMod, coastalMod] = await Promise.all([
    import("../../services/carrier-summit/src/index"),
    import("../../services/carrier-coastal/src/index"),
  ]);
  const secret = process.env.EVERGREEN_SCORER_SECRET!;
  await Promise.all([
    summitMod.default.fetch(
      new Request("http://localhost/sim/seed", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Evergreen-Internal": "1",
          "X-Evergreen-Scorer-Secret": secret,
        },
        body: JSON.stringify({ base: "empty" }),
      }),
    ),
    coastalMod.default.fetch(
      new Request("http://localhost/sim/seed", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Evergreen-Internal": "1",
          "X-Evergreen-Scorer-Secret": secret,
        },
        body: JSON.stringify({ base: "empty" }),
      }),
    ),
  ]);
  summitApp = summitMod.default;
  coastalApp = coastalMod.default;
});

afterAll(() => {
  if (prevModality === undefined) delete process.env.MODALITY_MODE;
  else process.env.MODALITY_MODE = prevModality;
  if (prevSecret === undefined) delete process.env.EVERGREEN_SCORER_SECRET;
  else process.env.EVERGREEN_SCORER_SECRET = prevSecret;
  if (createdTmpDir) {
    if (prevDataDir === undefined) delete process.env.EVERGREEN_DATA_DIR;
    else process.env.EVERGREEN_DATA_DIR = prevDataDir;
    rmSync(createdTmpDir, { recursive: true, force: true });
  }
});

describe("Portal Session Scope Isolation Across Real Carrier Services (T-16)", () => {
  test("a Summit session token is refused by Coastal", async () => {
    const token = await generateDevToken({
      scopes: ["carrier:quotes:read", "carrier:policies:read"],
    });

    const summitBoot = await summitApp.fetch(new Request("http://localhost/"));
    expect(summitBoot.status).toBe(200);
    const summitCookie = (summitBoot.headers.get("set-cookie") ?? "").split(";")[0]!;
    expect(summitCookie).toContain("evergreen_portal_boot_carrier-summit=");

    const summitSessRes = await summitApp.fetch(
      new Request("http://localhost/auth/portal-session", {
        headers: { Cookie: summitCookie },
      }),
    );
    expect(summitSessRes.status).toBe(200);
    const { session_token: summitSessionToken } = (await summitSessRes.json()) as {
      session_token: string;
    };
    expect(summitSessionToken).toStartWith("portal_sess_carrier-summit_");

    const summitAllowed = await summitApp.fetch(
      new Request("http://localhost/v1/summit/applications/APP-NONE/status", {
        headers: {
          Authorization: `Bearer ${token}`,
          "X-Portal-Session": summitSessionToken,
        },
      }),
    );
    expect(summitAllowed.status).toBe(404);

    const coastalRejected = await coastalApp.fetch(
      new Request("http://localhost/v1/coastal/policies/POL-NONE/id-card", {
        headers: {
          Authorization: `Bearer ${token}`,
          "X-Portal-Session": summitSessionToken,
        },
      }),
    );
    expect(coastalRejected.status).toBe(403);
    expect(((await coastalRejected.json()) as { error_code: string }).error_code).toBe(
      "MODALITY_VIOLATION",
    );

    const coastalBoot = await coastalApp.fetch(new Request("http://localhost/"));
    expect(coastalBoot.status).toBe(200);
    const coastalCookie = (coastalBoot.headers.get("set-cookie") ?? "").split(";")[0]!;
    const coastalSessRes = await coastalApp.fetch(
      new Request("http://localhost/auth/portal-session", {
        headers: { Cookie: coastalCookie },
      }),
    );
    expect(coastalSessRes.status).toBe(200);
    const { session_token: coastalSessionToken } = (await coastalSessRes.json()) as {
      session_token: string;
    };
    const coastalAccepted = await coastalApp.fetch(
      new Request("http://localhost/v1/coastal/policies/POL-NONE/id-card", {
        headers: {
          Authorization: `Bearer ${token}`,
          "X-Portal-Session": coastalSessionToken,
        },
      }),
    );
    expect(coastalAccepted.status).toBe(404);
  });

  test("rejects_coastal_session_on_summit", async () => {
    const token = await generateDevToken({
      scopes: ["carrier:quotes:read", "carrier:policies:read"],
    });

    const coastalBoot = await coastalApp.fetch(new Request("http://localhost/"));
    expect(coastalBoot.status).toBe(200);
    const coastalCookie = (coastalBoot.headers.get("set-cookie") ?? "").split(";")[0]!;
    const coastalSessRes = await coastalApp.fetch(
      new Request("http://localhost/auth/portal-session", {
        headers: { Cookie: coastalCookie },
      }),
    );
    expect(coastalSessRes.status).toBe(200);
    const { session_token: coastalSessionToken } = (await coastalSessRes.json()) as {
      session_token: string;
    };

    const summitRejected = await summitApp.fetch(
      new Request("http://localhost/v1/summit/quotes/QT-NONE", {
        headers: {
          Authorization: `Bearer ${token}`,
          "X-Portal-Session": coastalSessionToken,
        },
      }),
    );
    expect(summitRejected.status).toBe(403);
    expect(((await summitRejected.json()) as { error_code: string }).error_code).toBe(
      "MODALITY_VIOLATION",
    );
  });
});
