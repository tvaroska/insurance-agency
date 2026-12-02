# Single-Service Regenerative Blueprint (`services/claims` on `:3007`)

This blueprint implements the **Durable Ports, Disposable Adapters** pattern (combining DORA small-batch stability, Charity Majors' *Disposable Software vs. Durable Systems*, and Chad Fowler's *Regenerative Software / Phoenix Architecture*) on a single bounded microservice inside Evergreen Insurance Partners: **`services/claims` (`:3007`)**.

Rather than regenerating all 8 microservices at once, Hexagonal Architecture freezes the **Syntactic Driving Port** ([`../specs/claims.yaml`](../specs/claims.yaml)), the **Formal Behavioral Contract** ([`../specs/claims.behavior.yaml`](../specs/claims.behavior.yaml)), the **ODCS Data Contract** ([`../specs/claims/data.yaml`](../specs/claims/data.yaml)), the **Versioned Runtime Contract** ([`../specs/_common/runtime@1.0.0.yaml`](../specs/_common/runtime@1.0.0.yaml)), the **SHA-256 Contract Lock** ([`../specs/claims/contract.lock.json`](../specs/claims/contract.lock.json)), and the **Structural AST Contract** ([`../specs/ast.rules.yaml`](../specs/ast.rules.yaml)). That boundary isolates the entire `services/claims/` directory (including its ORM layer `services/claims/prisma/`, repository port `services/claims/src/ports/claims-repository.ts`, Prisma adapter `services/claims/src/adapters/prisma-claims-repository.ts`, domain logic `services/claims/src/domain/claims-domain.ts`, and HTTP routes `services/claims/src/routes/`) as a **Disposable Service Implementation** that any engineer or coding agent can delete from disk, regenerate in TypeScript/Bun or another language (Go, Python, Rust) from one self-contained bundle (`bun scripts/bundle-spec.ts claims --out /tmp/claims-bundle`), and verify against the held-out conformance suite without breaking sibling microservices or repo hygiene gates.

---

## 1. Architectural Boundary: Durable Contracts vs. Disposable Implementation

| Layer | Path | Durability | Role in the Phoenix Drill |
| :--- | :--- | :--- | :--- |
| **Syntactic Wire Contract (OpenAPI 3.0)** | [`../specs/claims.yaml`](../specs/claims.yaml) | **Frozen (Durable)** | Defines all REST paths, request/response JSON schemas, and OAuth 2.0 scopes (`claims:read`, `claims:write`, `claims:assign`, `claims:documents`). |
| **ODCS Data Contract (v3.0.2)** | [`../specs/claims/data.yaml`](../specs/claims/data.yaml) | **Frozen (Durable)** | Language-neutral schema for the 4 tables (`adjusters`, `claims`, `claim_documents`, `claim_timeline`), logical vs. SQLite physical types, foreign keys, `aiContext`, and quality/trap rules. Generates standard SQLite DDL directly. |
| **Formal Behavioral Contract (State Machine + DbC)** | [`../specs/claims.behavior.yaml`](../specs/claims.behavior.yaml) | **Frozen (Durable)** | Machine-readable finite state machine (`transitions`), input normalization aliases, `requires` preconditions, `ensures` postconditions, `claim_timeline` side-effects, and multi-step verification workflows. |
| **Versioned Runtime Contract** | [`../specs/_common/runtime@1.0.0.yaml`](../specs/_common/runtime@1.0.0.yaml) | **Frozen (Durable)** | Pins OAuth2 `/oauth/token`, JWT/scope guards, error envelope, cursor pagination, deterministic clock/PRNG, `/sim/*` control plane (`contract_version`, `contract_hash`), and OTLP `/sim/trace`. |
| **Contract Lockfile (SemVer + SHA-256)** | [`../specs/claims/contract.lock.json`](../specs/claims/contract.lock.json) | **Frozen (Durable)** | Pins `version` and SHA-256 `contract_hash` across all machine-readable contracts; verified by `scripts/check-contract-locks.ts` and reported by `GET /sim/status`. |
| **Declarative AST Contract (`ast-grep`)** | [`../specs/ast.rules.yaml`](../specs/ast.rules.yaml) | **Frozen (Durable)** | Tree-sitter AST invariants banning cross-microservice source imports, unsafe raw SQL, shell execution, non-deterministic RNG/wall-clock calls, and direct `PrismaClient` instantiation in route handlers. |
| **Held-Out Conformance & Smoke Contracts** | [`../tests/conformance/claims/`](../tests/conformance/claims/), [`../specs/smoke/claims.smoke.yaml`](../specs/smoke/claims.smoke.yaml) | **Frozen (Durable)** | Black-box HTTP + SQLite state conformance suite that validates any regenerated service (TS, Go, Python) over the wire without inspecting implementation files. |
| **Disposable Service Implementation** | `services/claims/` (`prisma/schema.prisma`, `src/ports/`, `src/domain/`, `src/routes/`, `src/index.ts`, `src/seed.ts`) | **Disposable (Regenerable)** | Safe to delete (`rm -rf services/claims/`) and regenerate from `bun scripts/bundle-spec.ts claims --out /tmp/claims-bundle` using any stack or ORM (Prisma, `bun:sqlite`, Go `database/sql`, etc.). |

---

## 2. Compilation Chain (`Idea` to `Spec` to `Frozen Contract` to `Code`)

### Stage A: Idea & Problem Physics

**Core Mission:** Provide a governed First Notice of Loss (FNOL), adjuster assignment, reserve tracking, and Special Investigations Unit (SIU) / attorney escalation audit service for an 11-person Property & Casualty (P&C) insurance brokerage (`services/claims` on port `:3007`).

**Why a Naive 1-Paragraph Prompt Fails:**
Asking an LLM to *"build a CRUD service for insurance claims and adjusters"* fails in production and benchmark evaluation for five domain-specific reasons:
1. **Multi-Agent Payload Aliasing:** Upstream CSR agents and deterministic reference workflows ([`../eval/agents/baseline-agent.ts`](../eval/agents/baseline-agent.ts)) submit either `claim_type` or `loss_type`, `loss_description` or `description`, and `reserve_amount` or `estimated_loss`, plus optional `adjuster_id` during initial FNOL intake (`POST /v1/claims/fnol` and `POST /v1/claims`).
2. **Forward-Only Status State Machine:** Claims cannot jump backward (for example, `settled` back to `investigating` or `reported` straight to `settled`). Only explicit forward transitions are valid, and `settled` / `denied` are terminal states.
3. **Adjuster Capacity & Active Guards:** Assigning a claim (at FNOL intake or via `/assign`) to an inactive adjuster (`active === 0`) or an adjuster whose open claims (`status NOT IN ('settled', 'denied')`) have reached `max_open_claims` must fail before mutating the claim record.
4. **Temporal Integrity on Loss Dates:** `loss_date` must match `YYYY-MM-DD`, represent a real calendar date, and never lie in the future relative to the simulated clock (`loss_date > today`).
5. **3rd-Line Audit Trail Completeness (`claim_timeline`):** Every FNOL creation, adjuster assignment, status transition, reserve update, note edit, and document upload must append a structured row to `claim_timeline`. Our 32-table SQLite State-Diff Auditor ([`../eval/evaluators/state-diff.ts`](../eval/evaluators/state-diff.ts)) grades database state directly rather than trusting chat transcripts.

### Stage B: Domain Specification & State-Machine Invariants

#### 1. Enumerations & Forward-Only State Machine (Defined in [`../specs/claims.behavior.yaml`](../specs/claims.behavior.yaml) and [`../specs/claims/data.yaml`](../specs/claims/data.yaml))

- **`CLAIM_TYPES`:** `["auto_collision", "auto_comprehensive", "property_damage", "theft", "liability", "medical", "fire", "water", "weather"]`
- **`CLAIM_STATUSES`:** `["reported", "assigned", "investigating", "reserved", "settled", "denied"]`
- **`DOCUMENT_TYPES`:** `["police_report", "medical_records", "photos", "estimate", "correspondence", "other"]`
- **`ADJUSTER_SPECIALTIES`:** `["auto", "property", "liability", "general"]`
- **`STATUS_TRANSITIONS` (Strict Forward-Only Graph):**
  - `reported` can transition to: `["assigned", "denied"]`
  - `assigned` can transition to: `["investigating", "denied"]`
  - `investigating` can transition to: `["reserved", "denied"]`
  - `reserved` can transition to: `["settled", "denied"]`
  - `settled` can transition to: `[]` (terminal)
  - `denied` can transition to: `[]` (terminal)

#### 2. Endpoint Behavioral Specification

| Endpoint | Scope | Input Validation & Normalization | Database & `claim_timeline` Side Effects | Response |
| :--- | :--- | :--- | :--- | :--- |
| **`POST /v1/claims/fnol` & `POST /v1/claims`** | `claims:write` | Normalize `claim_type = body.claim_type ?? body.loss_type`, `loss_description = body.loss_description ?? body.description`, and `reserve_amount = body.reserve_amount ?? body.estimated_loss`. Require `policy_id`, `client_id`, `claim_type`, `loss_date`, `loss_description` (`<= 5000` chars). Validate `claim_type` in `CLAIM_TYPES`, `loss_date` valid calendar `YYYY-MM-DD` and `<= simulated today` (`out_of_range`), `reserve_amount >= 0`, and if `adjuster_id` is supplied verify adjuster exists (`404`), `active !== 0` (`invalid_enum`), and `openCount < max_open_claims` (`out_of_range`). | Generate `claim_id = CLM-${year}-${6_digit_seq}`. Persist `status = adjuster_id ? "assigned" : "reported"`, `reserve_amount`, and `adjuster_id`. Append `claim_timeline` `status_change` event. | `201 Created` with created claim row |
| **`GET /v1/claims`** | `claims:read` | Optional filters: `status` (`CLAIM_STATUSES`), `claim_type` (`CLAIM_TYPES`), `client_id`, `policy_id`, `date_from`, `date_to`, plus `limit` and `cursor`. | Query `claims` ordered by `created_at DESC, claim_id DESC` with base64 cursor pagination (`{ data, pagination }`). | `200 OK` paginated response (`{ data, pagination }`) |
| **`GET /v1/claims/:claim_id`** | `claims:read` | Require existing `claim_id` (else `404 NOT_FOUND`). | Fetch `claim`, assigned `adjuster` (if `adjuster_id` set), `timeline` (`ORDER BY created_at ASC`), and `documents`. | `200 OK` with `{ ...claim, adjuster, timeline, documents }` |
| **`POST /v1/claims/:claim_id/assign`** | `claims:assign` | Require `adjuster_id`. Verify claim exists (`404`) and adjuster exists (`404`). If `!adjuster.active`, return `400` (`field: "adjuster_id"`, `code: "invalid_enum"`). Count open claims (`status NOT IN ('settled', 'denied')`); if `openCount >= adjuster.max_open_claims`, return `400` (`field: "adjuster_id"`, `code: "out_of_range"`). | Update `adjuster_id` and `updated_at` (plus `status = "assigned"` if `claim.status === "reported"`). Append `claim_timeline` `assignment` event, and if transitioning from `reported`, append `status_change` (`reported` to `assigned`). | `200 OK` with updated claim row |
| **`PATCH /v1/claims/:claim_id`** | `claims:write` | Require at least one of `status`, `reserve_amount`, `settlement_amount`, `notes` (else `400` on `field: "body"`, `code: "required"`). Validate `status` in `CLAIM_STATUSES`, `reserve_amount >= 0`, `settlement_amount >= 0`, `notes <= 5000`. If `body.status !== claim.status`, enforce `STATUS_TRANSITIONS[claim.status]` (`invalid_enum` on illegal transition). | Update claim fields and `updated_at`. Append `claim_timeline` events for each changed attribute: `status_change`, `reserve_change`, and `note` (`description: "Notes updated."`). | `200 OK` with updated claim row |
| **`GET /v1/claims/:claim_id/timeline`** | `claims:read` | Verify claim exists (`404`). | Query `claim_timeline` for `claim_id` ordered by `created_at ASC`. | `200 OK` with `{ data: events }` |
| **`POST /v1/claims/:claim_id/documents`** | `claims:documents` | Require `document_type` (in `DOCUMENT_TYPES`), `file_name` (`<= 255`), `file_path` (`<= 1000`). Verify claim exists (`404`). | Create `claim_documents` row with `document_id = DOC-${hex8}` and `uploaded_at = simulated now`. Append `claim_timeline` `document_upload` event (`new_value: document_id`). | `201 Created` with created document row |
| **`GET /v1/adjusters`** | `claims:read` | Optional filters: `specialty` (in `ADJUSTER_SPECIALTIES`) and `active` (`"0"` or `"1"`). | Fetch matching adjusters, count open claims (`status NOT IN ('settled', 'denied')`), and return `open_claims_count`. | `200 OK` with `{ data: results }` |

---

## 3. Clean-Room Phoenix Drill

### Step 1: Export a Self-Contained Bundle and Delete the Disposable Implementation

```bash
# 1. Materialize a standalone clean-room spec bundle (OpenAPI + ODCS data.yaml + generated schema.sql + behavior.yaml + runtime@1.0.0.yaml + contract.lock.json + seed files):
bun scripts/bundle-spec.ts claims --out /tmp/claims-bundle

# 2. Delete the entire disposable service (including prisma/) or only its domain/route adapters:
rm -rf services/claims/

# 3. Verify repo hygiene, ODCS data contracts, and contract locks remain 100% green even while services/claims/ is absent:
python3 -B scripts/check_docs_and_specs.py
bun test tests/repo-hygiene.test.ts tests/data-contract.test.ts
bun scripts/check-contract-locks.ts
```

### Step 2: Regenerate from the Clean-Room Bundle (TypeScript/Bun, Go, or Python)

Provide only `/tmp/claims-bundle` (never the old implementation) to a clean coding-agent session:

```text
Build the Evergreen Claims microservice (`:3007`) cleanly from the standalone spec bundle in `/tmp/claims-bundle`:
1. Read `bundle-manifest.json`, `openapi.yaml`, `data.yaml` (and generated `schema.sql`), `behavior.yaml`, `spec.md`, `contract.lock.json`, and `_common/runtime@1.0.0.yaml`.
2. Implement the persistence layer against SQLite using standard SQL DDL derived from `data.yaml` (no Prisma requirement; any ORM or direct SQLite driver is permitted) behind a `ClaimsRepository` port and a pure domain module (`claims-domain`).
3. Report `contract_version` and `contract_hash` from `contract.lock.json` on `GET /sim/status`.
4. Do NOT modify any file under `specs/` or `tests/conformance/`.
5. Verify against `./scripts/gate.sh claims`, `./scripts/gate.sh conformance`, and `bun scripts/check-contract-locks.ts`.
```

### Step 3: Deterministic Verification Gate

```bash
# 1. Verify contract locks and ODCS data contracts:
bun scripts/check-contract-locks.ts
bun test tests/data-contract.test.ts tests/repo-hygiene.test.ts

# 2. Run Claims unit + behavioral contract tests (for TS/Bun adapters) and black-box HTTP conformance:
./scripts/gate.sh claims
bun test tests/conformance/claims/

# 3. Verify zero drift across all frozen durable contracts:
git diff --exit-code specs/ tests/conformance/

# 4. Run full 8-service preflight and 53-variant harness validation:
./scripts/gate.sh showcase-check
./scripts/gate.sh validate-harness
```
