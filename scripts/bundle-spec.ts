#!/usr/bin/env bun
/**
 * Materializes a self-contained clean-room specification bundle for one
 * Evergreen service (or --all services) with zero implicit workspace links.
 *
 * Usage:
 *   bun scripts/bundle-spec.ts <service> --out <dir>
 *   bun scripts/bundle-spec.ts --all --out <dir>
 */
import { createHash } from "crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { basename, dirname, join, relative, resolve } from "path";
import {
  EVERGREEN_SERVICES,
  RUNTIME_CONTRACT_REL,
  SERVICE_EXTRA_COMMON_CONTRACTS,
  SERVICE_PEER_DEPENDENCIES,
  computeServiceContractDigest,
  generateSqliteDdl,
  loadContractLock,
  loadDataContract,
  type EvergreenServiceName,
} from "../packages/shared/src/data-contract";

const IMPLICIT_LINK_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: "Prisma schema reference", regex: /prisma\/schema\.prisma/i },
  { label: "implicit packages/shared link", regex: /\]\((?:\.\.\/)+packages\/shared/i },
  { label: "implicit services/ link", regex: /\]\((?:\.\.\/)+services\//i },
];

export interface BundleManifest {
  service: EvergreenServiceName;
  version: string;
  contract_hash: string;
  runtime_contract: string;
  peer_contracts: Record<string, { version: string; contract_hash: string }>;
  files: Record<string, string>;
}

function sha256(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function copyChecked(src: string, dest: string, bundleRoot: string, manifestFiles: Record<string, string>) {
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest);
  manifestFiles[relative(bundleRoot, dest)] = sha256(dest);
}

export function checkNoImplicitLinks(service: EvergreenServiceName, repoRoot: string): string[] {
  const issues: string[] = [];
  const checkFiles = [
    `specs/${service}.spec.md`,
    `specs/${service}.behavior.yaml`,
    `specs/${service}/data.yaml`,
  ];
  for (const rel of checkFiles) {
    const abs = join(repoRoot, rel);
    if (!existsSync(abs)) continue;
    const text = readFileSync(abs, "utf-8");
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const { label, regex } of IMPLICIT_LINK_PATTERNS) {
        if (regex.test(line)) {
          // Allow disposable_service_root / disposable_targets YAML listing in behavior.yaml
          if (rel.endsWith(".behavior.yaml") && /^\s*-\s*services\//.test(line)) continue;
          // Allow backticked prose notes mentioning disposable prisma/schema.prisma in spec.md
          if (rel.endsWith(".spec.md") && !/\]\([^)]*prisma\/schema\.prisma/i.test(line) && label === "Prisma schema reference") {
            continue;
          }
          issues.push(`${rel}:${i + 1}: forbidden ${label}`);
        }
      }
    }
  }
  return issues;
}

export function bundleServiceSpec(
  service: EvergreenServiceName,
  outDir: string,
  repoRoot = resolve(import.meta.dir, ".."),
): BundleManifest {
  const linkIssues = checkNoImplicitLinks(service, repoRoot);
  if (linkIssues.length > 0) {
    throw new Error(`Implicit links detected for ${service}:\n  ${linkIssues.join("\n  ")}`);
  }

  const dataContract = loadDataContract(service, repoRoot);
  const lock = loadContractLock(service, repoRoot);
  if (!lock) {
    throw new Error(
      `Missing specs/${service}/contract.lock.json. Run 'bun scripts/check-contract-locks.ts --write' first.`,
    );
  }
  if (lock.runtime_contract !== RUNTIME_CONTRACT_REL) {
    throw new Error(
      `Runtime contract pin mismatch for ${service}: lock=${lock.runtime_contract} expected=${RUNTIME_CONTRACT_REL}`,
    );
  }
  const digest = computeServiceContractDigest(service, repoRoot, lock.runtime_contract);
  if (digest.contract_hash !== lock.contract_hash) {
    throw new Error(
      `Contract lock hash mismatch for ${service}: lock=${lock.contract_hash} actual=${digest.contract_hash}`,
    );
  }

  const bundleRoot = resolve(outDir);
  rmSync(bundleRoot, { recursive: true, force: true });
  mkdirSync(bundleRoot, { recursive: true });

  const manifestFiles: Record<string, string> = {};

  copyChecked(join(repoRoot, "specs", `${service}.yaml`), join(bundleRoot, "openapi.yaml"), bundleRoot, manifestFiles);
  copyChecked(join(repoRoot, "specs", service, "data.yaml"), join(bundleRoot, "data.yaml"), bundleRoot, manifestFiles);
  copyChecked(join(repoRoot, "specs", `${service}.spec.md`), join(bundleRoot, "spec.md"), bundleRoot, manifestFiles);
  copyChecked(
    join(repoRoot, "specs", service, "contract.lock.json"),
    join(bundleRoot, "contract.lock.json"),
    bundleRoot,
    manifestFiles,
  );

  const smokePath = join(repoRoot, "specs", "smoke", `${service}.smoke.yaml`);
  if (existsSync(smokePath)) {
    copyChecked(smokePath, join(bundleRoot, "smoke.yaml"), bundleRoot, manifestFiles);
  }
  const behaviorPath = join(repoRoot, "specs", `${service}.behavior.yaml`);
  if (existsSync(behaviorPath)) {
    copyChecked(behaviorPath, join(bundleRoot, "behavior.yaml"), bundleRoot, manifestFiles);
  }

  // Generate standard SQLite DDL directly from data.yaml
  const ddlText = [
    `-- Generated from specs/${service}/data.yaml (${dataContract.version})`,
    "PRAGMA foreign_keys = ON;",
    "",
    ...generateSqliteDdl(dataContract),
    "",
  ].join("\n\n");
  const ddlPath = join(bundleRoot, "schema.sql");
  writeFileSync(ddlPath, ddlText, "utf-8");
  manifestFiles["schema.sql"] = sha256(ddlPath);

  // Copy explicit version-pinned shared runtime & lookup contracts
  const commonFiles = [
    lock.runtime_contract || RUNTIME_CONTRACT_REL,
    ...(SERVICE_EXTRA_COMMON_CONTRACTS[service] ?? []),
  ];
  for (const rel of commonFiles) {
    copyChecked(join(repoRoot, rel), join(bundleRoot, "_common", basename(rel)), bundleRoot, manifestFiles);
  }

  // Copy explicit version-pinned peer OpenAPI contracts and locks after verifying peer digests
  const peers = SERVICE_PEER_DEPENDENCIES[service];
  for (const peer of peers) {
    const peerLock = loadContractLock(peer, repoRoot);
    if (!peerLock) {
      throw new Error(`Missing peer contract lock for ${peer} (required by ${service})`);
    }
    const pinnedPeer = lock.peer_contracts?.[peer];
    if (
      !pinnedPeer ||
      pinnedPeer.version !== peerLock.version ||
      pinnedPeer.contract_hash !== peerLock.contract_hash
    ) {
      throw new Error(
        `Peer contract pin mismatch for ${service} -> ${peer}: pinned=${pinnedPeer?.version}@${pinnedPeer?.contract_hash?.slice(0, 12)} peerLock=${peerLock.version}@${peerLock.contract_hash.slice(0, 12)}`,
      );
    }
    const peerDigest = computeServiceContractDigest(peer, repoRoot, peerLock.runtime_contract);
    if (peerDigest.contract_hash !== peerLock.contract_hash) {
      throw new Error(
        `Peer contract digest drift for ${peer} (required by ${service}): lock=${peerLock.contract_hash} actual=${peerDigest.contract_hash}`,
      );
    }
    const peerDir = join(bundleRoot, "peers", `${peer}@${peerLock.version}`);
    copyChecked(join(repoRoot, "specs", `${peer}.yaml`), join(peerDir, "openapi.yaml"), bundleRoot, manifestFiles);
    copyChecked(
      join(repoRoot, "specs", peer, "contract.lock.json"),
      join(peerDir, "contract.lock.json"),
      bundleRoot,
      manifestFiles,
    );
  }

  // Copy only the seed files declared by this service's data.yaml
  const seedFiles = new Set<string>();
  for (const tbl of dataContract.schema) {
    if (tbl.seedSource.file) seedFiles.add(tbl.seedSource.file);
  }
  for (const seedFile of [...seedFiles].sort()) {
    for (const dirName of ["seed", "seed-clean"]) {
      const src = join(repoRoot, "data", dirName, seedFile);
      if (existsSync(src)) {
        copyChecked(src, join(bundleRoot, "data", dirName, seedFile), bundleRoot, manifestFiles);
      }
    }
  }

  const manifest: BundleManifest = {
    service,
    version: lock.version,
    contract_hash: lock.contract_hash,
    runtime_contract: `_common/${basename(lock.runtime_contract)}`,
    peer_contracts: lock.peer_contracts,
    files: Object.fromEntries(Object.entries(manifestFiles).sort(([a], [b]) => a.localeCompare(b))),
  };
  writeFileSync(join(bundleRoot, "bundle-manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf-8");
  return manifest;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let target = "";
  let outDir = "";
  let all = false;
  let root = resolve(import.meta.dir, "..");

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--all") {
      all = true;
    } else if (arg === "--out" && args[i + 1]) {
      outDir = args[++i];
    } else if (arg === "--root" && args[i + 1]) {
      root = resolve(args[++i]);
    } else if (!arg.startsWith("-")) {
      target = arg;
    }
  }

  if (!outDir || (!all && !target)) {
    console.error("Usage: bun scripts/bundle-spec.ts <service|--all> --out <dir> [--root <repoRoot>]");
    process.exit(1);
  }

  if (all) {
    for (const svc of EVERGREEN_SERVICES) {
      const m = bundleServiceSpec(svc, join(outDir, svc), root);
      console.log(`Bundled ${svc}@${m.version} (${m.contract_hash.slice(0, 12)}) -> ${join(outDir, svc)} (${Object.keys(m.files).length} files)`);
    }
  } else {
    if (!EVERGREEN_SERVICES.includes(target as EvergreenServiceName)) {
      console.error(`Unknown service '${target}'. Valid services: ${EVERGREEN_SERVICES.join(", ")}`);
      process.exit(1);
    }
    const m = bundleServiceSpec(target as EvergreenServiceName, outDir, root);
    console.log(`Bundled ${target}@${m.version} (${m.contract_hash.slice(0, 12)}) -> ${outDir} (${Object.keys(m.files).length} files)`);
  }
}
