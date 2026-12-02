#!/usr/bin/env bun
/**
 * Generates or verifies per-service contract lockfiles (specs/<svc>/contract.lock.json),
 * peer contract pins, implicit-link absence, and eval consumer pins.
 *
 * Usage:
 *   bun scripts/check-contract-locks.ts                # verify all 8 locks + eval pins
 *   bun scripts/check-contract-locks.ts --write        # update lockfiles + eval/contract-pins.json
 *   bun scripts/check-contract-locks.ts --root <dir>   # verify against an alternate repo copy
 */
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join, resolve } from "path";
import {
  EVERGREEN_SERVICES,
  RUNTIME_CONTRACT_REL,
  SERVICE_PEER_DEPENDENCIES,
  computeServiceContractDigest,
  loadContractLock,
  loadDataContract,
  type ContractLock,
  type EvergreenServiceName,
  type PeerContractPin,
} from "../packages/shared/src/data-contract";
import { checkNoImplicitLinks } from "./bundle-spec";

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export interface EvalContractPins {
  runtime_contract: string;
  services: Record<EvergreenServiceName, { version: string; contract_hash: string }>;
}

export function buildExpectedLocks(repoRoot: string): Record<EvergreenServiceName, ContractLock> {
  const firstPass = {} as Record<EvergreenServiceName, { version: string; contract_hash: string; files: Record<string, string> }>;
  for (const svc of EVERGREEN_SERVICES) {
    const dataContract = loadDataContract(svc, repoRoot);
    const digest = computeServiceContractDigest(svc, repoRoot, RUNTIME_CONTRACT_REL);
    firstPass[svc] = {
      version: dataContract.version,
      contract_hash: digest.contract_hash,
      files: digest.files,
    };
  }

  const locks = {} as Record<EvergreenServiceName, ContractLock>;
  for (const svc of EVERGREEN_SERVICES) {
    const peers: Record<string, PeerContractPin> = {};
    for (const peer of SERVICE_PEER_DEPENDENCIES[svc]) {
      peers[peer] = {
        version: firstPass[peer].version,
        contract_hash: firstPass[peer].contract_hash,
      };
    }
    locks[svc] = {
      service: svc,
      version: firstPass[svc].version,
      contract_hash: firstPass[svc].contract_hash,
      runtime_contract: RUNTIME_CONTRACT_REL,
      peer_contracts: peers,
      files: firstPass[svc].files,
    };
  }
  return locks;
}

export function writeContractLocks(repoRoot: string): Record<EvergreenServiceName, ContractLock> {
  const locks = buildExpectedLocks(repoRoot);
  for (const svc of EVERGREEN_SERVICES) {
    const lockPath = join(repoRoot, "specs", svc, "contract.lock.json");
    writeFileSync(lockPath, `${JSON.stringify(locks[svc], null, 2)}\n`, "utf-8");
  }

  const pins: EvalContractPins = {
    runtime_contract: RUNTIME_CONTRACT_REL,
    services: Object.fromEntries(
      EVERGREEN_SERVICES.map((svc) => [
        svc,
        { version: locks[svc].version, contract_hash: locks[svc].contract_hash },
      ]),
    ) as EvalContractPins["services"],
  };
  writeFileSync(
    join(repoRoot, "eval", "contract-pins.json"),
    `${JSON.stringify(pins, null, 2)}\n`,
    "utf-8",
  );
  return locks;
}

export function verifyContractLocks(repoRoot: string): string[] {
  const errors: string[] = [];
  const expected = buildExpectedLocks(repoRoot);

  for (const svc of EVERGREEN_SERVICES) {
    const linkIssues = checkNoImplicitLinks(svc, repoRoot);
    errors.push(...linkIssues);

    const actual = loadContractLock(svc, repoRoot);
    const exp = expected[svc];
    if (!actual) {
      errors.push(`specs/${svc}/contract.lock.json is missing`);
      continue;
    }
    if (actual.service !== svc) {
      errors.push(`specs/${svc}/contract.lock.json: service='${actual.service}' expected '${svc}'`);
    }
    if (!SEMVER_RE.test(actual.version)) {
      errors.push(`specs/${svc}/contract.lock.json: version '${actual.version}' is not valid SemVer`);
    }
    if (actual.version !== exp.version) {
      errors.push(
        `specs/${svc}/contract.lock.json: version='${actual.version}' disagrees with specs/${svc}/data.yaml version='${exp.version}'`,
      );
    }
    if (actual.runtime_contract !== exp.runtime_contract) {
      errors.push(
        `specs/${svc}/contract.lock.json: runtime_contract='${actual.runtime_contract}' expected '${exp.runtime_contract}'`,
      );
    }
    if (actual.contract_hash !== exp.contract_hash) {
      errors.push(
        `specs/${svc}/contract.lock.json: contract_hash drift (locked=${actual.contract_hash.slice(0, 12)} actual=${exp.contract_hash.slice(0, 12)}). Bump version and run 'bun scripts/check-contract-locks.ts --write'.`,
      );
    }
    const expectedFiles = Object.keys(exp.files).sort();
    const actualFiles = Object.keys(actual.files ?? {}).sort();
    if (JSON.stringify(expectedFiles) !== JSON.stringify(actualFiles)) {
      errors.push(
        `specs/${svc}/contract.lock.json: tracked file list mismatch (locked=${actualFiles.join(",")} actual=${expectedFiles.join(",")})`,
      );
    } else {
      for (const rel of expectedFiles) {
        if (actual.files[rel] !== exp.files[rel]) {
          errors.push(`specs/${svc}/contract.lock.json: file hash drift for ${rel}`);
        }
      }
    }
    if (JSON.stringify(actual.peer_contracts ?? {}) !== JSON.stringify(exp.peer_contracts)) {
      errors.push(`specs/${svc}/contract.lock.json: peer_contracts pin drift`);
    }
  }

  // Verify eval consumer pins
  const pinsPath = join(repoRoot, "eval", "contract-pins.json");
  if (!existsSync(pinsPath)) {
    errors.push("eval/contract-pins.json is missing");
  } else {
    const pins = JSON.parse(readFileSync(pinsPath, "utf-8")) as EvalContractPins;
    if (pins.runtime_contract !== RUNTIME_CONTRACT_REL) {
      errors.push(`eval/contract-pins.json: runtime_contract='${pins.runtime_contract}' expected '${RUNTIME_CONTRACT_REL}'`);
    }
    for (const svc of EVERGREEN_SERVICES) {
      const pin = pins.services?.[svc];
      if (!pin) {
        errors.push(`eval/contract-pins.json: missing pin for '${svc}'`);
        continue;
      }
      if (pin.version !== expected[svc].version || pin.contract_hash !== expected[svc].contract_hash) {
        errors.push(
          `eval/contract-pins.json: consumer pin drift for '${svc}' (pinned=${pin.version}@${pin.contract_hash.slice(0, 12)} expected=${expected[svc].version}@${expected[svc].contract_hash.slice(0, 12)})`,
        );
      }
    }
  }

  return errors;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let write = false;
  let root = resolve(import.meta.dir, "..");

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--write") {
      write = true;
    } else if (args[i] === "--root" && args[i + 1]) {
      root = resolve(args[++i]);
    }
  }

  if (write) {
    const locks = writeContractLocks(root);
    for (const svc of EVERGREEN_SERVICES) {
      console.log(`Locked ${svc}@${locks[svc].version} (${locks[svc].contract_hash.slice(0, 12)})`);
    }
    console.log("Updated eval/contract-pins.json");
    process.exit(0);
  }

  const errors = verifyContractLocks(root);
  if (errors.length > 0) {
    console.error(`Contract lock verification FAILED (${errors.length} issue(s)):`);
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(`Contract lock verification PASSED (${EVERGREEN_SERVICES.length} services + eval consumer pins).`);
}
