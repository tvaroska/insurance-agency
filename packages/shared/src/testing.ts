import { Database } from "bun:sqlite";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { generateDevToken, type AuthVariables } from "./auth";
import type { CorrelationVariables } from "./correlation";
import { applyDataContractSchema } from "./data-contract";

export type AppVariables = CorrelationVariables & AuthVariables;

const activeTempDirs = new Set<string>();
let exitHookRegistered = false;

function registerTempCleanupHook() {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.once("exit", () => {
    for (const dir of activeTempDirs) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore fs cleanup errors at exit
      }
    }
    activeTempDirs.clear();
  });
}

/**
 * Resolves the database URL for testing, preferring TEST_DATABASE_URL if set.
 */
export function getTestDatabaseUrl(defaultDbPath: string): string {
  return process.env.TEST_DATABASE_URL ?? `file:${defaultDbPath}`;
}

/**
 * Creates an isolated Prisma Client backed by a temporary SQLite database
 * (or TEST_DATABASE_URL when set) alongside a bun:sqlite handle.
 * When `serviceName` is provided, creates tables directly from `specs/<serviceName>/data.yaml`.
 */
export function createTestPrismaClient<T>(
  PrismaClientClass: new (opts: any) => T,
  defaultPrefix = "test-prisma-",
  serviceName?: string,
): {
  prisma: T;
  sqlite: Database;
  dbPath: string;
  url: string;
  cleanup: () => Promise<void>;
} {
  registerTempCleanupHook();
  const tmpDir = mkdtempSync(join(tmpdir(), defaultPrefix));
  activeTempDirs.add(tmpDir);
  const defaultDbPath = join(tmpDir, "test.db");
  const url = getTestDatabaseUrl(defaultDbPath);
  const sqlitePath = url.startsWith("file:") ? url.slice("file:".length) : defaultDbPath;

  const sqlite = new Database(sqlitePath);
  sqlite.exec("PRAGMA journal_mode = WAL;");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  if (serviceName) {
    applyDataContractSchema(sqlite, serviceName);
  }

  const adapter = new PrismaLibSql({ url });
  const prisma = new PrismaClientClass({ adapter });

  const cleanup = async () => {
    try {
      await (prisma as any)?.$disconnect?.();
    } catch {
      // ignore disconnect errors during test teardown
    }
    try {
      sqlite.close();
    } catch {
      // ignore close errors
    }
    try {
      rmSync(tmpDir, { recursive: true, force: true });
      activeTempDirs.delete(tmpDir);
    } catch {
      // ignore fs cleanup errors
    }
  };

  return { prisma, sqlite, dbPath: sqlitePath, url, cleanup };
}

/**
 * Inserts a single fixture row directly into a bun:sqlite table, normalizing JS booleans
 * to 0/1 and quoting column identifiers (such as `"limit"`).
 */
export function insertSqliteRow(
  sqlite: Database,
  table: string,
  row: Record<string, unknown>,
): void {
  const entries = Object.entries(row).filter(([, v]) => v !== undefined);
  const cols = entries.map(([k]) => `"${k.replace(/"/g, '""')}"`).join(", ");
  const placeholders = entries.map(() => "?").join(", ");
  const values = entries.map(([, v]) =>
    typeof v === "boolean" ? (v ? 1 : 0) : (v ?? null),
  );
  sqlite
    .prepare(`INSERT INTO "${table}" (${cols}) VALUES (${placeholders})`)
    .run(...(values as any[]));
}

/**
 * Generates an Authorization header with a JWT token containing the given scopes.
 * Uses the provided test secret (should match process.env.JWT_SECRET set in test setup).
 */
export async function authHeader(secret: string, scopes: string[]) {
  const token = await generateDevToken({ secret, scopes });
  return { Authorization: `Bearer ${token}` };
}
