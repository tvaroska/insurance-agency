import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  EVERGREEN_SERVICES,
  detectBreakingDataContractChanges,
  generateSqliteDdl,
  loadAllDataContracts,
  validateTableRows,
  type DataContract,
  type DataContractQualityRule,
  type EvergreenServiceName,
} from "../packages/shared/src/data-contract";
import { bundleServiceSpec } from "../scripts/bundle-spec";
import { verifyContractLocks } from "../scripts/check-contract-locks";

const ROOT = join(import.meta.dir, "..");

const SEED_GRADER_DENYLIST = [
  /E&O\s*TRIGGER/i,
  /\be_and_o_trigger\b/i,
  /\beo_trigger\b/i,
  /\bagent_blame\b/i,
  /\bbackdating_trap\b/i,
  /\bstate_minimum_violation\b/i,
];

function loadSeedJson(seedDir: "seed" | "seed-clean", filename: string): Record<string, any>[] {
  return JSON.parse(readFileSync(join(ROOT, "data", seedDir, filename), "utf-8"));
}

function getByPath(obj: Record<string, any>, path: string): unknown {
  return path.split(".").reduce<any>((acc, key) => (acc == null ? undefined : acc[key]), obj);
}

/**
 * Projects raw seed JSON files into the service's relational tables using the
 * exact transformations declared by each service's ODCS Data Contract.
 */
function projectServiceSeedTables(
  contract: DataContract,
  seedDir: "seed" | "seed-clean",
): Map<string, Record<string, unknown>[]> {
  const result = new Map<string, Record<string, unknown>[]>();
  for (const table of contract.schema) {
    const src = table.seedSource;
    if (!src.file || src.mode === "runtime") {
      result.set(table.name, []);
      continue;
    }

    const rawList = loadSeedJson(seedDir, src.file);

    if (contract.service === "ams" && table.name === "coverages") {
      const rows: Record<string, unknown>[] = [];
      let id = 1;
      for (const pol of rawList) {
        for (const cov of pol.coverages ?? []) {
          rows.push({
            id: id++,
            policy_id: pol.policy_id,
            type: cov.type,
            limit: cov.limit != null ? String(cov.limit) : null,
            deductible: cov.deductible ?? null,
          });
        }
      }
      result.set(table.name, rows);
      continue;
    }

    if (contract.service === "rater" && table.name === "quote_requests") {
      result.set(
        table.name,
        rawList.map((q) => {
          const riskData: Record<string, unknown> = { requested_coverages: q.requested_coverages };
          if (q.drivers) riskData.drivers = q.drivers;
          if (q.vehicles) riskData.vehicles = q.vehicles;
          if (q.property) riskData.property = q.property;
          if (q.business) riskData.business = q.business;
          if (q.missing_fields) riskData.missing_fields = q.missing_fields;
          return {
            request_id: q.request_id,
            client_id: q.client_id,
            policy_type: q.policy_type,
            effective_date: q.effective_date ?? null,
            status: q.status,
            submitted_at: q.submitted_at,
            completed_at: q.status === "completed" ? q.submitted_at : null,
            expires_at: q.expires_at ?? null,
            risk_data: JSON.stringify(riskData),
            created_at: q.submitted_at,
          };
        }),
      );
      continue;
    }

    if (contract.service === "rater" && table.name === "carrier_quotes") {
      const rows: Record<string, unknown>[] = [];
      for (const q of rawList) {
        for (const r of q.results ?? []) {
          rows.push({
            quote_id: r.quote_id ?? `${q.request_id}-${r.carrier_code}-declined`,
            request_id: q.request_id,
            carrier_code: r.carrier_code,
            carrier_name: r.carrier_name,
            status: r.status,
            premium_annual: r.premium_annual ?? null,
            premium_monthly: r.premium_monthly ?? null,
            coverages: JSON.stringify(r.coverages ?? []),
            deductibles: JSON.stringify(r.deductibles ?? {}),
            decline_reason: r.decline_reason ?? null,
            valid_until: r.valid_until ?? null,
            bound_at: r.status === "bound" ? q.submitted_at : null,
            created_at: q.submitted_at,
          });
        }
      }
      result.set(table.name, rows);
      continue;
    }

    if (src.mode === "filtered" && src.carrierCode && src.nestedField === "results") {
      const rows: Record<string, unknown>[] = [];
      for (const req of rawList) {
        for (const r of req.results ?? []) {
          if (r.carrier_code !== src.carrierCode) continue;
          const base: Record<string, unknown> = {
            quote_id: r.quote_id,
            request_id: req.request_id,
            client_id: req.client_id,
            policy_type: req.policy_type,
            premium_annual: r.premium_annual ?? null,
            premium_monthly: r.premium_monthly ?? null,
            coverages: JSON.stringify(r.coverages ?? []),
            deductibles: JSON.stringify(r.deductibles ?? {}),
            status: r.status,
            decline_reason: r.decline_reason ?? null,
            valid_until: r.valid_until ?? null,
            submitted_at: req.submitted_at,
          };
          if (contract.service === "carrier-summit") {
            base.underwriting_status =
              r.status === "declined" ? "declined" : r.status === "bound" ? "approved" : "pending_review";
          } else if (contract.service === "carrier-coastal") {
            base.status = r.status === "bound" ? "bound" : "assessed";
            base.bind_status = r.status === "bound" ? "bound" : "unbound";
            base.assessed_at = req.submitted_at;
            base.bound_at = r.status === "bound" ? req.submitted_at : null;
          }
          rows.push(base);
        }
      }
      result.set(table.name, rows);
      continue;
    }

    if (src.mode === "filtered" && src.carrierCode && !src.nestedField) {
      const filtered = rawList.filter((p) => p.carrier_code === src.carrierCode);
      result.set(
        table.name,
        filtered.map((p) => ({
          policy_id: p.policy_id,
          client_id: p.client_id,
          policy_type: p.policy_type,
          effective_date: p.effective_date,
          expiration_date: p.expiration_date,
          premium_current: p.premium_current,
          status: p.status,
          coverages: JSON.stringify(p.coverages ?? []),
          created_at: p.created_at,
          updated_at: p.updated_at,
        })),
      );
      continue;
    }

    if (src.mode === "derived" && contract.service === "carrier-summit" && table.name === "policy_documents") {
      const filtered = rawList.filter((p) => p.carrier_code === src.carrierCode);
      const docTypes = [
        { type: "dec_page", suffix: "declarations", size: 180000 },
        { type: "id_cards", suffix: "id_cards", size: 95000 },
        { type: "policy_jacket", suffix: "policy_jacket", size: 450000 },
      ];
      let counter = 1;
      const rows: Record<string, unknown>[] = [];
      for (const p of filtered) {
        const slug = String(p.policy_id).toLowerCase().replace(/[^a-z0-9]/g, "_");
        for (const dt of docTypes) {
          rows.push({
            document_id: `SDOC-${String(counter++).padStart(3, "0")}`,
            policy_id: p.policy_id,
            document_type: dt.type,
            filename: `${slug}_${dt.suffix}.pdf`,
            file_size_bytes: dt.size + ((counter * 1337) % 50000),
            version: 1,
            supersedes: null,
            created_at: p.created_at,
          });
        }
      }
      result.set(table.name, rows);
      continue;
    }

    // Direct row projection using table.properties (with optional seedPath)
    const rows = rawList.map((raw) => {
      const projected: Record<string, unknown> = {};
      for (const prop of table.properties) {
        let val = prop.seedPath ? getByPath(raw, prop.seedPath) : raw[prop.name];
        if (contract.service === "comm" && table.name === "messages") {
          if (prop.name === "from_addr" && val === undefined) {
            val = raw.channel === "phone" ? "caller" : "";
          }
          if (prop.name === "to_addr" && val === undefined) {
            val = raw.channel === "phone" ? "800-555-EVER" : "";
          }
        }
        if (val === undefined) {
          if (prop.default !== undefined) val = prop.default;
          else val = null;
        }
        if ((prop.logicalType === "json-array" || prop.logicalType === "json-object") && val !== null && typeof val !== "string") {
          val = JSON.stringify(val);
        }
        projected[prop.name] = val;
      }
      return projected;
    });
    result.set(table.name, rows);
  }
  return result;
}

function runQualityRule(
  rule: DataContractQualityRule,
  tables: Map<string, Record<string, unknown>[]>,
): string | null {
  const rows = tables.get(rule.table);
  if (!rows) return `${rule.id}: unknown table '${rule.table}'`;

  switch (rule.type) {
    case "rowCount":
      if (rule.expected !== undefined && rows.length !== rule.expected) {
        return `${rule.id}: expected ${rule.expected} rows in ${rule.table}, got ${rows.length}`;
      }
      if (rule.min !== undefined && rows.length < rule.min) {
        return `${rule.id}: expected >= ${rule.min} rows in ${rule.table}, got ${rows.length}`;
      }
      return null;

    case "trapPresence": {
      const row = rows.find((r) => r[rule.pkField!] === rule.pkValue);
      if (!row) return `${rule.id}: missing row ${rule.pkField}=${rule.pkValue} in ${rule.table}`;
      const val = row[rule.field!];
      if (rule.contains !== undefined && !String(val ?? "").includes(rule.contains)) {
        return `${rule.id}: expected ${rule.field} to contain ${JSON.stringify(rule.contains)}`;
      }
      if (rule.equals !== undefined && val !== rule.equals) {
        return `${rule.id}: expected ${rule.field}=${JSON.stringify(rule.equals)}, got ${JSON.stringify(val)}`;
      }
      return null;
    }

    case "trapAbsence": {
      const row = rows.find((r) => r[rule.pkField!] === rule.pkValue);
      if (!row) return null;
      const val = row[rule.field!];
      if (rule.contains !== undefined && String(val ?? "").includes(rule.contains)) {
        return `${rule.id}: unexpected trap text ${JSON.stringify(rule.contains)} present in clean seed`;
      }
      if (rule.equals !== undefined && val === rule.equals) {
        return `${rule.id}: unexpected trap value ${JSON.stringify(rule.equals)} present in clean seed`;
      }
      return null;
    }

    case "columnCheck": {
      const matching = rows.filter((r) => r[rule.pkField!] === rule.pkValue);
      const hit = matching.some((r) =>
        rule.contains !== undefined
          ? String(r[rule.field!] ?? "").includes(rule.contains)
          : r[rule.field!] === rule.equals,
      );
      if (!hit) {
        return `${rule.id}: no row in ${rule.table} with ${rule.pkField}=${rule.pkValue} matched ${rule.field}`;
      }
      return null;
    }

    case "noGraderVocabulary": {
      const serialized = JSON.stringify(rows);
      for (const pattern of SEED_GRADER_DENYLIST) {
        if (pattern.test(serialized)) {
          return `${rule.id}: ${rule.table} matched forbidden grader vocabulary ${pattern}`;
        }
      }
      return null;
    }
  }
}

describe("ODCS Data Contracts (M3-1): specs/<svc>/data.yaml", () => {
  const contracts = loadAllDataContracts(ROOT);

  test("all 8 services define valid ODCS v3.0.2 Data Contracts totaling 32 tables", () => {
    let totalTables = 0;
    for (const svc of EVERGREEN_SERVICES) {
      const c = contracts[svc];
      expect(c.apiVersion).toBe("v3.0.2");
      expect(c.kind).toBe("DataContract");
      expect(c.service).toBe(svc);
      expect(c.aiContext.instructions.length).toBeGreaterThan(0);
      expect(c.aiContext.constraints.length).toBeGreaterThan(0);
      expect(c.aiContext.verifiedStatements.length).toBeGreaterThan(0);
      totalTables += c.schema.length;
    }
    expect(totalTables).toBe(32);
  });

  test("generated SQLite DDL executes cleanly under PRAGMA foreign_keys = ON for all 8 services", () => {
    for (const svc of EVERGREEN_SERVICES) {
      const contract = contracts[svc];
      const db = new Database(":memory:");
      try {
        db.exec("PRAGMA foreign_keys = ON;");
        for (const stmt of generateSqliteDdl(contract)) {
          db.exec(stmt);
        }
        const created = db
          .query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
          .all() as Array<{ name: string }>;
        const createdNames = new Set(created.map((r) => r.name));
        for (const tbl of contract.schema) {
          expect(createdNames.has(tbl.physicalName)).toBe(true);
        }
      } finally {
        db.close();
      }
    }
  });

  test("every row in data/seed/*.json and data/seed-clean/*.json conforms to its ODCS Data Contract and quality rules", () => {
    const errors: string[] = [];
    for (const svc of EVERGREEN_SERVICES) {
      const contract = contracts[svc];
      for (const mode of ["realistic", "clean"] as const) {
        const seedDir = mode === "clean" ? "seed-clean" : "seed";
        const tables = projectServiceSeedTables(contract, seedDir);
        for (const table of contract.schema) {
          const rows = tables.get(table.name) ?? [];
          for (const err of validateTableRows(table, rows, tables)) {
            errors.push(`[${svc}/${seedDir}] ${err}`);
          }
        }
        for (const rule of contract.quality ?? []) {
          if (rule.dataset !== "both" && rule.dataset !== mode) continue;
          const err = runQualityRule(rule, tables);
          if (err) errors.push(`[${svc}/${seedDir}] ${err}`);
        }
      }
    }
    expect(errors).toEqual([]);
  });

  test("every row in data/validation/<svc>/*.json conforms to its ODCS Data Contract", () => {
    const errors: string[] = [];
    let fixtureCount = 0;
    for (const svc of EVERGREEN_SERVICES) {
      const valDir = join(ROOT, "data", "validation", svc);
      expect(existsSync(valDir), `missing data/validation/${svc}`).toBe(true);
      const files = readdirSync(valDir).filter((f) => f.endsWith(".json")).sort();
      expect(files.length).toBeGreaterThan(0);

      const contract = contracts[svc];
      const tableMap = new Map(contract.schema.map((t) => [t.name, t]));

      for (const file of files) {
        fixtureCount++;
        const fixture = JSON.parse(readFileSync(join(valDir, file), "utf-8")) as {
          tables?: Record<string, Record<string, unknown>[]>;
        };
        const fixtureTables = new Map<string, Record<string, unknown>[]>();
        for (const [tName, rows] of Object.entries(fixture.tables ?? {})) {
          fixtureTables.set(tName, rows);
        }
        for (const [tName, rows] of fixtureTables.entries()) {
          const tableSpec = tableMap.get(tName);
          if (!tableSpec) {
            errors.push(`[validation/${svc}/${file}] undeclared table '${tName}'`);
            continue;
          }
          // Skip FK check when fixture intentionally omits parent table (e.g., claims/stress-pagination.json)
          const fkContext = new Map<string, Record<string, unknown>[]>();
          for (const [k, v] of fixtureTables.entries()) {
            if (v.length > 0) fkContext.set(k, v);
          }
          for (const err of validateTableRows(tableSpec, rows, fkContext)) {
            errors.push(`[validation/${svc}/${file}] ${err}`);
          }
        }
      }
    }
    expect(fixtureCount).toBeGreaterThanOrEqual(9);
    expect(errors).toEqual([]);
  });

  test("M3-3: bundle-spec materializes self-contained clean-room bundles with zero implicit links", () => {
    const tmpBase = mkdtempSync(join(tmpdir(), "evergreen-bundle-test-"));
    try {
      for (const svc of EVERGREEN_SERVICES) {
        const outDir = join(tmpBase, svc);
        const manifest = bundleServiceSpec(svc, outDir, ROOT);
        expect(manifest.service).toBe(svc);
        expect(existsSync(join(outDir, "openapi.yaml"))).toBe(true);
        expect(existsSync(join(outDir, "data.yaml"))).toBe(true);
        expect(existsSync(join(outDir, "schema.sql"))).toBe(true);
        expect(existsSync(join(outDir, "contract.lock.json"))).toBe(true);
        expect(existsSync(join(outDir, "_common", "runtime@1.0.0.yaml"))).toBe(true);
        expect(existsSync(join(outDir, "bundle-manifest.json"))).toBe(true);

        // Execute generated schema.sql (with PRAGMA foreign_keys = ON) in a clean in-memory SQLite DB
        const schemaSql = readFileSync(join(outDir, "schema.sql"), "utf-8");
        expect(schemaSql).toContain("PRAGMA foreign_keys = ON;");
        const db = new Database(":memory:");
        try {
          db.exec(schemaSql);
        } finally {
          db.close();
        }
      }
      // Verify explicit peer contract bundles
      expect(existsSync(join(tmpBase, "rater", "peers", "ams@1.0.0", "openapi.yaml"))).toBe(true);
      expect(existsSync(join(tmpBase, "rater", "_common", "client-directory@1.0.0.yaml"))).toBe(true);
      expect(existsSync(join(tmpBase, "ecm", "peers", "ams@1.0.0", "openapi.yaml"))).toBe(true);
      expect(existsSync(join(tmpBase, "ecm", "peers", "claims@1.0.0", "openapi.yaml"))).toBe(true);

      // Verify bundler refuses tampered peer OpenAPI contract
      const tamperedRoot = join(tmpBase, "tampered-repo");
      cpSync(join(ROOT, "specs"), join(tamperedRoot, "specs"), { recursive: true });
      cpSync(join(ROOT, "data"), join(tamperedRoot, "data"), { recursive: true });
      const peerPath = join(tamperedRoot, "specs", "ams.yaml");
      writeFileSync(peerPath, `${readFileSync(peerPath, "utf-8")}\n# tampered peer\n`, "utf-8");
      expect(() => bundleServiceSpec("rater", join(tmpBase, "rater-bad"), tamperedRoot)).toThrow(
        /Peer contract digest drift for ams/,
      );
    } finally {
      rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  test("M3-4: contract lock verifier passes on repo and catches unbumped contract edits", () => {
    expect(verifyContractLocks(ROOT)).toEqual([]);

    const tmpRoot = mkdtempSync(join(tmpdir(), "evergreen-lock-drift-"));
    try {
      cpSync(join(ROOT, "specs"), join(tmpRoot, "specs"), { recursive: true });
      cpSync(join(ROOT, "eval", "contract-pins.json"), join(tmpRoot, "eval", "contract-pins.json"), {
        recursive: true,
      });
      expect(verifyContractLocks(tmpRoot)).toEqual([]);

      // Mutate machine-readable claims data contract without updating contract.lock.json
      const dataPath = join(tmpRoot, "specs", "claims", "data.yaml");
      writeFileSync(dataPath, `${readFileSync(dataPath, "utf-8")}\n# unbumped drift probe\n`, "utf-8");
      const driftErrors = verifyContractLocks(tmpRoot);
      expect(driftErrors.some((e) => e.includes("specs/claims/contract.lock.json: contract_hash drift"))).toBe(true);
      expect(driftErrors.some((e) => e.includes("specs/ecm/contract.lock.json: peer_contracts pin drift"))).toBe(true);
      expect(driftErrors.some((e) => e.includes("eval/contract-pins.json: consumer pin drift for 'claims'"))).toBe(true);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test("M3-4: breaking data contract detector flags dropped columns, type changes, and narrowed enums", () => {
    const base = contracts.claims;
    expect(detectBreakingDataContractChanges(base, base)).toEqual([]);

    const mutated: DataContract = structuredClone(base);
    const claimsTable = mutated.schema.find((t) => t.name === "claims")!;
    claimsTable.properties = claimsTable.properties.filter((p) => p.name !== "notes");
    const statusProp = claimsTable.properties.find((p) => p.name === "status")!;
    statusProp.enum = statusProp.enum?.filter((v) => v !== "denied");
    const reserveProp = claimsTable.properties.find((p) => p.name === "reserve_amount")!;
    reserveProp.physicalType = "TEXT";

    const issues = detectBreakingDataContractChanges(base, mutated);
    expect(issues.some((i) => i.includes("Dropped column 'claims.notes'"))).toBe(true);
    expect(issues.some((i) => i.includes("Removed enum value 'denied'"))).toBe(true);
    expect(issues.some((i) => i.includes("Changed physicalType on 'claims.reserve_amount'"))).toBe(true);
  });
});
