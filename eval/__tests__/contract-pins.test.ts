import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join, resolve } from "path";
import {
  EVERGREEN_SERVICES,
  loadAllDataContracts,
  loadContractLock,
} from "../../packages/shared/src/data-contract";
import { PRIMARY_KEY_CANDIDATES } from "../evaluators/state-diff";
import type { EvalContractPins } from "../../scripts/check-contract-locks";

const ROOT = resolve(import.meta.dir, "..", "..");

describe("Eval consumer contract pins (M3-4)", () => {
  test("eval/contract-pins.json matches every service specs/<svc>/contract.lock.json", () => {
    const pins = JSON.parse(
      readFileSync(join(ROOT, "eval", "contract-pins.json"), "utf-8"),
    ) as EvalContractPins;

    for (const svc of EVERGREEN_SERVICES) {
      const lock = loadContractLock(svc, ROOT);
      expect(lock).not.toBeNull();
      expect(pins.services[svc]).toEqual({
        version: lock!.version,
        contract_hash: lock!.contract_hash,
      });
    }
  });

  test("state-diff PRIMARY_KEY_CANDIDATES covers every primary key declared in ODCS data.yaml", () => {
    const contracts = loadAllDataContracts(ROOT);
    const candidates = new Set<string>(PRIMARY_KEY_CANDIDATES);
    const missing: string[] = [];

    for (const svc of EVERGREEN_SERVICES) {
      for (const tbl of contracts[svc].schema) {
        const pk = tbl.properties.find((p) => p.primaryKey);
        if (!pk || !candidates.has(pk.name)) {
          missing.push(`${svc}.${tbl.physicalName}(${pk?.name ?? "none"})`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
