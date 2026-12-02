import { createHash } from "crypto";
import { existsSync, readFileSync } from "fs";
import { join, resolve } from "path";
import type { Database } from "bun:sqlite";

export const EVERGREEN_SERVICES = [
  "ams",
  "rater",
  "crm",
  "ecm",
  "comm",
  "carrier-summit",
  "carrier-coastal",
  "claims",
] as const;

export type EvergreenServiceName = (typeof EVERGREEN_SERVICES)[number];

export type LogicalType =
  | "string"
  | "integer"
  | "number"
  | "boolean"
  | "date"
  | "timestamp"
  | "currency"
  | "enum"
  | "json-array"
  | "json-object";

export type PhysicalType = "TEXT" | "INTEGER" | "REAL";

export interface DataContractReference {
  table: string;
  column: string;
}

export interface DataContractProperty {
  name: string;
  logicalType: LogicalType;
  physicalType: PhysicalType;
  required: boolean;
  primaryKey?: boolean;
  autoincrement?: boolean;
  default?: string | number | boolean;
  enum?: string[];
  pattern?: string;
  references?: DataContractReference;
  seedPath?: string;
  description?: string;
}

export interface DataContractSeedSource {
  file: string | null;
  mode: "direct" | "nested" | "filtered" | "derived" | "runtime";
  carrierCode?: string;
  nestedField?: string;
}

export interface DataContractTable {
  name: string;
  physicalName: string;
  physicalType: "table";
  description: string;
  seedSource: DataContractSeedSource;
  properties: DataContractProperty[];
}

export interface DataContractAiContext {
  instructions: string[];
  constraints: string[];
  verifiedStatements: string[];
}

export interface DataContractQualityRule {
  id: string;
  description: string;
  dataset: "realistic" | "clean" | "both";
  table: string;
  type:
    | "rowCount"
    | "trapPresence"
    | "trapAbsence"
    | "noGraderVocabulary"
    | "columnCheck";
  expected?: number;
  min?: number;
  pkField?: string;
  pkValue?: string;
  field?: string;
  contains?: string;
  equals?: unknown;
}

export interface DataContract {
  apiVersion: string;
  kind: "DataContract";
  id: string;
  version: string;
  status: string;
  name: string;
  domain: string;
  service: EvergreenServiceName;
  aiContext: DataContractAiContext;
  schema: DataContractTable[];
  quality?: DataContractQualityRule[];
}

export interface PeerContractPin {
  version: string;
  contract_hash: string;
}

export interface ContractLock {
  service: EvergreenServiceName;
  version: string;
  contract_hash: string;
  runtime_contract: string;
  peer_contracts: Record<string, PeerContractPin>;
  files: Record<string, string>;
}

export const RUNTIME_CONTRACT_REL = "specs/_common/runtime@1.0.0.yaml";

export const SERVICE_PEER_DEPENDENCIES: Record<EvergreenServiceName, EvergreenServiceName[]> = {
  ams: [],
  rater: ["ams"],
  crm: [],
  ecm: ["ams", "claims"],
  comm: [],
  "carrier-summit": [],
  "carrier-coastal": [],
  claims: [],
};

export const SERVICE_EXTRA_COMMON_CONTRACTS: Partial<Record<EvergreenServiceName, string[]>> = {
  rater: ["specs/_common/client-directory@1.0.0.yaml"],
};

const SQLITE_RESERVED_IDENTIFIERS = new Set([
  "abort", "action", "all", "alter", "and", "as", "asc", "autoincrement",
  "between", "by", "case", "check", "conflict", "constraint", "create",
  "default", "delete", "desc", "distinct", "drop", "else", "end", "except",
  "exists", "fail", "foreign", "from", "group", "having", "ignore", "in",
  "index", "insert", "intersect", "into", "is", "join", "key", "limit",
  "match", "not", "null", "offset", "on", "or", "order", "primary",
  "references", "replace", "rollback", "select", "set", "table", "temp",
  "then", "to", "transaction", "trigger", "union", "unique", "update",
  "using", "values", "view", "when", "where",
]);

function quoteIdentifier(ident: string): string {
  if (SQLITE_RESERVED_IDENTIFIERS.has(ident.toLowerCase()) || /[^a-zA-Z0-9_]/.test(ident)) {
    return `"${ident.replace(/"/g, '""')}"`;
  }
  return ident;
}

function formatSqlDefault(value: string | number | boolean, physicalType: PhysicalType): string {
  if (typeof value === "boolean") {
    return value ? "1" : "0";
  }
  if (typeof value === "number") {
    return String(value);
  }
  if (physicalType === "INTEGER" || physicalType === "REAL") {
    return String(value);
  }
  return `'${value.replace(/'/g, "''")}'`;
}

export function resolveRepoRoot(explicitRoot?: string): string {
  if (explicitRoot) return resolve(explicitRoot);
  return resolve(import.meta.dir, "..", "..", "..");
}

export function loadDataContract(serviceName: string, repoRoot?: string): DataContract {
  const root = resolveRepoRoot(repoRoot);
  const contractPath = join(root, "specs", serviceName, "data.yaml");
  if (!existsSync(contractPath)) {
    throw new Error(`Missing ODCS data contract: ${contractPath}`);
  }
  const raw = readFileSync(contractPath, "utf-8");
  const parsed = Bun.YAML.parse(raw) as DataContract;
  if (!parsed || parsed.kind !== "DataContract" || !Array.isArray(parsed.schema)) {
    throw new Error(`Invalid ODCS data contract in ${contractPath}`);
  }
  return parsed;
}

export function loadAllDataContracts(repoRoot?: string): Record<EvergreenServiceName, DataContract> {
  const out = {} as Record<EvergreenServiceName, DataContract>;
  for (const svc of EVERGREEN_SERVICES) {
    out[svc] = loadDataContract(svc, repoRoot);
  }
  return out;
}

/**
 * Generates SQLite CREATE TABLE IF NOT EXISTS DDL statements in schema order
 * (parents before children) directly from an ODCS Data Contract.
 */
export function generateSqliteDdl(contract: DataContract): string[] {
  return contract.schema.map((table) => {
    const colLines = table.properties.map((prop) => {
      const parts: string[] = [quoteIdentifier(prop.name), prop.physicalType];
      if (prop.primaryKey) {
        parts.push("PRIMARY KEY");
        if (prop.autoincrement) {
          parts.push("AUTOINCREMENT");
        }
      } else if (prop.required) {
        parts.push("NOT NULL");
      }
      if (prop.default !== undefined) {
        parts.push(`DEFAULT ${formatSqlDefault(prop.default, prop.physicalType)}`);
      }
      if (prop.references) {
        parts.push(
          `REFERENCES ${quoteIdentifier(prop.references.table)}(${quoteIdentifier(prop.references.column)})`,
        );
      }
      return `  ${parts.join(" ")}`;
    });
    return `CREATE TABLE IF NOT EXISTS ${quoteIdentifier(table.physicalName)} (\n${colLines.join(",\n")}\n);`;
  });
}

export function applyDataContractSchema(
  sqlite: Database,
  serviceName: string,
  repoRoot?: string,
): void {
  const contract = loadDataContract(serviceName, repoRoot);
  for (const stmt of generateSqliteDdl(contract)) {
    sqlite.exec(stmt);
  }
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function isValidLogicalValue(prop: DataContractProperty, value: unknown): string | null {
  if (value === null || value === undefined) {
    return prop.required && prop.default === undefined && !prop.autoincrement
      ? `missing required value`
      : null;
  }

  switch (prop.logicalType) {
    case "string":
      if (typeof value !== "string") return `expected string, got ${typeof value}`;
      break;
    case "enum":
      if (typeof value !== "string") return `expected enum string, got ${typeof value}`;
      if (prop.enum && prop.enum.length > 0 && !prop.enum.includes(value)) {
        return `value '${value}' not in enum [${prop.enum.join(", ")}]`;
      }
      break;
    case "date":
      if (typeof value !== "string" || !ISO_DATE_RE.test(value)) {
        return `expected YYYY-MM-DD date, got ${JSON.stringify(value)}`;
      }
      break;
    case "timestamp":
      if (typeof value !== "string" || !ISO_TIMESTAMP_RE.test(value)) {
        return `expected ISO-8601 timestamp, got ${JSON.stringify(value)}`;
      }
      break;
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value)) {
        return `expected integer, got ${JSON.stringify(value)}`;
      }
      break;
    case "number":
    case "currency":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return `expected finite number, got ${JSON.stringify(value)}`;
      }
      break;
    case "boolean":
      if (typeof value !== "boolean" && value !== 0 && value !== 1) {
        return `expected boolean or 0/1, got ${JSON.stringify(value)}`;
      }
      break;
    case "json-array":
      if (Array.isArray(value)) break;
      if (typeof value === "string") {
        try {
          const parsed = JSON.parse(value);
          if (Array.isArray(parsed)) break;
        } catch {
          // handled below
        }
      }
      return `expected JSON array (or array literal), got ${typeof value}`;
    case "json-object":
      if (typeof value === "object" && !Array.isArray(value)) break;
      if (typeof value === "string") {
        try {
          const parsed = JSON.parse(value);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) break;
        } catch {
          // handled below
        }
      }
      return `expected JSON object (or object literal), got ${typeof value}`;
  }

  if (prop.pattern && typeof value === "string") {
    const re = new RegExp(prop.pattern);
    if (!re.test(value)) {
      return `value ${JSON.stringify(value)} does not match pattern ${prop.pattern}`;
    }
  }
  return null;
}

export function validateTableRows(
  table: DataContractTable,
  rows: Record<string, unknown>[],
  contextTables?: Map<string, Record<string, unknown>[]>,
): string[] {
  const errors: string[] = [];
  const pkProp = table.properties.find((p) => p.primaryKey);
  const seenPk = new Set<string>();
  const propNames = new Set(table.properties.map((p) => p.name));

  // Build FK parent lookup sets when contextTables is provided
  const parentSets = new Map<string, Set<string>>();
  if (contextTables) {
    for (const prop of table.properties) {
      if (!prop.references) continue;
      const parentRows = contextTables.get(prop.references.table);
      if (!parentRows) continue;
      const key = `${prop.references.table}.${prop.references.column}`;
      parentSets.set(
        key,
        new Set(parentRows.map((r) => String(r[prop.references!.column] ?? ""))),
      );
    }
  }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    for (const col of Object.keys(row)) {
      if (!propNames.has(col)) {
        errors.push(`${table.name}[${i}]: undeclared column '${col}'`);
      }
    }
    if (pkProp && !pkProp.autoincrement) {
      const pkVal = row[pkProp.name];
      if (pkVal === undefined || pkVal === null || pkVal === "") {
        errors.push(`${table.name}[${i}]: missing primary key '${pkProp.name}'`);
      } else {
        const keyStr = String(pkVal);
        if (seenPk.has(keyStr)) {
          errors.push(`${table.name}[${i}]: duplicate primary key '${pkProp.name}=${keyStr}'`);
        }
        seenPk.add(keyStr);
      }
    }
    for (const prop of table.properties) {
      const val = row[prop.name];
      const err = isValidLogicalValue(prop, val);
      if (err) {
        errors.push(`${table.name}[${i}].${prop.name}: ${err}`);
      }
      if (prop.references && val !== null && val !== undefined && contextTables) {
        const key = `${prop.references.table}.${prop.references.column}`;
        const parentSet = parentSets.get(key);
        if (parentSet && !parentSet.has(String(val))) {
          errors.push(
            `${table.name}[${i}].${prop.name}: foreign key '${String(val)}' missing in ${key}`,
          );
        }
      }
    }
  }
  return errors;
}

function sha256File(absPath: string): string {
  const bytes = readFileSync(absPath);
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Computes the deterministic SHA-256 hash across a service's machine-readable
 * contract files (OpenAPI, ODCS data.yaml, smoke.yaml, optional behavior.yaml,
 * shared runtime contract, and any pinned common lookup contracts), excluding
 * prose .spec.md files.
 */
export function computeServiceContractDigest(
  serviceName: string,
  repoRoot?: string,
  runtimeContractRel = RUNTIME_CONTRACT_REL,
): { contract_hash: string; files: Record<string, string> } {
  const root = resolveRepoRoot(repoRoot);
  const extraCommon =
    SERVICE_EXTRA_COMMON_CONTRACTS[serviceName as EvergreenServiceName] ?? [];
  const required = [
    `specs/${serviceName}.yaml`,
    `specs/${serviceName}/data.yaml`,
    runtimeContractRel,
    ...extraCommon,
  ];
  const optional = [
    `specs/smoke/${serviceName}.smoke.yaml`,
    `specs/${serviceName}.behavior.yaml`,
  ];
  const files: Record<string, string> = {};
  for (const rel of required) {
    const abs = join(root, rel);
    if (!existsSync(abs)) {
      throw new Error(`Missing required contract file for '${serviceName}': ${rel}`);
    }
    files[rel] = sha256File(abs);
  }
  for (const rel of optional) {
    const abs = join(root, rel);
    if (existsSync(abs)) {
      files[rel] = sha256File(abs);
    }
  }
  const canonical = Object.entries(files)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}:${v}`)
    .join("\n");
  const contract_hash = createHash("sha256").update(canonical).digest("hex");
  return { contract_hash, files };
}

/**
 * Compares two versions of an ODCS DataContract and returns breaking-change
 * diagnostics (dropped tables/columns, physical/logical type changes, newly
 * required columns without defaults, or narrowed enums).
 */
export function detectBreakingDataContractChanges(
  previous: DataContract,
  next: DataContract,
): string[] {
  const issues: string[] = [];
  const nextTables = new Map(next.schema.map((t) => [t.physicalName, t]));
  for (const prevTable of previous.schema) {
    const nextTable = nextTables.get(prevTable.physicalName);
    if (!nextTable) {
      issues.push(`Dropped table '${prevTable.physicalName}'`);
      continue;
    }
    const nextProps = new Map(nextTable.properties.map((p) => [p.name, p]));
    for (const prevProp of prevTable.properties) {
      const nextProp = nextProps.get(prevProp.name);
      if (!nextProp) {
        issues.push(`Dropped column '${prevTable.physicalName}.${prevProp.name}'`);
        continue;
      }
      if (prevProp.physicalType !== nextProp.physicalType) {
        issues.push(
          `Changed physicalType on '${prevTable.physicalName}.${prevProp.name}': ${prevProp.physicalType} -> ${nextProp.physicalType}`,
        );
      }
      if (prevProp.logicalType !== nextProp.logicalType) {
        issues.push(
          `Changed logicalType on '${prevTable.physicalName}.${prevProp.name}': ${prevProp.logicalType} -> ${nextProp.logicalType}`,
        );
      }
      if (!prevProp.required && nextProp.required && nextProp.default === undefined) {
        issues.push(
          `Made '${prevTable.physicalName}.${prevProp.name}' required without default`,
        );
      }
      if (prevProp.enum && nextProp.enum) {
        const nextSet = new Set(nextProp.enum);
        for (const val of prevProp.enum) {
          if (!nextSet.has(val)) {
            issues.push(
              `Removed enum value '${val}' from '${prevTable.physicalName}.${prevProp.name}'`,
            );
          }
        }
      }
    }
  }
  return issues;
}

export function loadContractLock(serviceName: string, repoRoot?: string): ContractLock | null {
  const root = resolveRepoRoot(repoRoot);
  const lockPath = join(root, "specs", serviceName, "contract.lock.json");
  if (!existsSync(lockPath)) return null;
  return JSON.parse(readFileSync(lockPath, "utf-8")) as ContractLock;
}
