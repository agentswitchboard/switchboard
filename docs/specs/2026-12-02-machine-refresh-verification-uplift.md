# Verification Design: Machine-Refresh Stateful PBT & `verify-auth` Uplift

- **Date:** 2026-12-02
- **Branch:** `feat/machine-refresh-verification-uplift` (from `origin/main` @ `1162c9df0ef475eb97287ab4d5071b320734127a`)
- **Adopted Sources of Correctness:**
  - `docs/specs/2026-12-02-machine-refresh-resilience.md`
  - `packages/sign-in-core/src/machine-login/machine-login-contracts.ts`
  - `packages/sign-in-core/src/machine-login/machine-token-policy.ts`
- **Allowed Write Scope (Strict Non-Overlap):**
  - `packages/sign-in-core/src/better-auth/*.test.ts`
  - `packages/sign-in-core/src/machine-login/*.test.ts`
  - `packages/sign-in-test-support/**`
  - `scripts/verify-auth/**`
  - `.agents/skills/verify-auth/**` (with `.claude/skills/verify-auth -> ../../.agents/skills/verify-auth` confirmed intact)
  - `docs/specs/2026-12-02-machine-refresh-verification-uplift.md`
- **Forbidden Paths (Owned by Parallel Tracks):**
  - Zero edits to non-test production source under `packages/sign-in-core/src/**` (unless Hegel PBT uncovers a real product defect, in which case stop and report immediately).
  - Zero edits to `packages/sign-in-host-node/**`, `packages/sign-in-host-cloudflare/**`, `packages/switchboard-auth-ui/**`, `packages/switchboard-ui/**`, `packages/sign-in-core/src/pages/**`, `verification/**`, or `.agents/skills/verify-auth/references/staging.md` (and keep the `Staging sign-in` row in `SKILL.md` untouched).

---

## 1. Five-Tier Verification Plan

| Tier | Scope for This Deliverable | Concrete Artifact(s) |
| --- | --- | --- |
| **Tier 1 (Core Unit)** | Existing surgical unit tests for policy, contributor, release fence, atomic rotation, and device response projection, plus `verify-auth` journey selection unit tests. No UI component changes (`@vitest/browser` N/A — backend sign-in verification uplift with no new UI components). | `scripts/verify-auth/verification-selection.unit.test.ts` (updated to include `machine-login`) |
| **Tier 2 (Pure PBT — `@hegeldev/hegel`)** | Pure property-based tests over `isMachineDecisionCurrent` and `isMachineTokenCurrent` across generated clock offsets, skew values, redemption ages, and lifetimes. | `packages/sign-in-core/src/machine-login/machine-token-policy.hegel.unit.test.ts` |
| **Tier 3 (Integration Stateful PBT — `@hegeldev/hegel`)** | Stateful `@hegeldev/hegel` model driving generated multi-step operation sequences over real HTTP `/api/auth/oauth2/token` against real `workerd + D1` (`SIGN_IN_TEST_HOST=cloudflare`) and real `Node + SQLite` (`SIGN_IN_TEST_HOST=node`), with controlled Central responder, controlled clock, concurrency barrier, and real DB/signing fault injection. | `packages/sign-in-test-support/src/fuzz/machine-refresh-state-model.ts`, `packages/sign-in-test-support/src/machine-refresh-resilience.hegel.host.e2e.test.ts` |
| **Tier 4 (Real-Entry E2E)** | Real built local hosts exercising browser step-up/deny device login (`machine-device-login.host.e2e.test.ts`), V1–V6 resilience (`machine-refresh-resilience.host.e2e.test.ts`), and stateful Hegel PBT (`machine-refresh-resilience.hegel.host.e2e.test.ts`) on both `cloudflare` and `node`. (No web UI surface changed — Bombadil N/A.) | Exercised via `pnpm test:e2e:host` and `scripts/verify-auth/machine-login.ts` |
| **Tier 5 (Living `verify-auth` Skill & Cold-Start Script)** | Close `Machine login` out of `Open` in `.agents/skills/verify-auth/SKILL.md` with reference doc `.agents/skills/verify-auth/references/machine-login.md` and self-describing cold-start entry `scripts/verify-auth/machine-login.ts` wired into `scripts/verify-auth/verification-flows.ts` and `verification-cli.ts`. | `.agents/skills/verify-auth/SKILL.md`, `.agents/skills/verify-auth/references/machine-login.md`, `scripts/verify-auth/machine-login.ts`, `scripts/verify-auth/verification-flows.ts`, `scripts/verify-auth/verification-cli.ts` |

---

## 2. Deliverable 1 — Tier 2 & Tier 3 Hegel Property-Based Tests

### 2.1 Tier 2 Pure Policy PBT (`packages/sign-in-core/src/machine-login/machine-token-policy.hegel.unit.test.ts`)

Using `@hegeldev/hegel` (`testCases: 200`, `derandomize: true`, `database: hegel.Database.disabled`):

1. **`isMachineDecisionCurrent` invariant:** Draw `now` (around `1_800_000_000`), `decidedOffset` spanning `[-120, +30]` (including exact boundary values `-61`, `-60`, `-1`, `0`, `5`, `6`), and `grantDelta` spanning `[-10, +3700]` (including `0`, `1`, `3600`, `3601`). Assert result equals the independent spec predicate:
   - `decidedAt <= now + 5`
   - `now <= decidedAt + 60`
   - `grantExpiresAt > now`
   - `grantExpiresAt > decidedAt`
   - `grantExpiresAt <= decidedAt + 3600`
2. **`isMachineTokenCurrent` invariant:** Draw `now`, `iatOffset` spanning `[-60, +30]` (including `0`, `5`, `6`), and `ttl` spanning `[-10, +3700]` (including `0`, `1`, `3600`, `3601`). Assert result equals the independent spec predicate:
   - `iat <= now + 5`
   - `exp > now`
   - `exp > iat`
   - `exp - iat <= 3600`

### 2.2 Tier 3 Stateful Machine-Refresh Integration PBT

- **Independent Reference Model:** `packages/sign-in-test-support/src/fuzz/machine-refresh-state-model.ts`
  - Pure, deterministic state model (no production helper imports for expected verdicts!) tracking:
    - `enrollmentId`, `machineId`, `activeToken` (the single currently active refresh token or `null` if family wiped), `clientDisabled: boolean`, `familyWiped: boolean`, `nowSec: number`
    - `retiredTokens`: list of `{ token: string; rotatedAtSec: number; successorToken: string }`
  - Pure expected-outcome classifier derived solely from `docs/specs/2026-12-02-machine-refresh-resilience.md` (constants `5s` skew, `60s` redemption window, `300s` replay window, `3600s` max TTL):
    - `classifyActiveRefresh({ skewSec, lifetimeSec, faultKind })`
    - `classifyRetiredReplay({ tokenRecord, activeToken, nowSec, skewSec, lifetimeSec, faultKind })`
- **Real-Host Stateful Test Suite:** `packages/sign-in-test-support/src/machine-refresh-resilience.hegel.host.e2e.test.ts`
  - Boots `startLocalAuthHarness` once in `beforeAll` (respecting `SIGN_IN_TEST_HOST=cloudflare` on real `workerd + D1` and `SIGN_IN_TEST_HOST=node` on real `Node + SQLite`, using `useControlledSignInClock()`, live JWKS verifier via `createObservedProofJwks`, and `afterAll(() => harness?.close())`).
  - Uses `hegel.testAsync(boundShrinking(...), fuzzSettings(25))` with `hegel.stateful.runAsync(testCase, machine, state, { stepCount: 12 })` (configurable via `SIGN_IN_FUZZ_CASES`, deterministic seed via `fuzzSeed`).
  - **Operations (StateMachine rules):**
    1. `advance-clock`: Advance sign-in clock by drawn delta from `[0, 1, 5, 30, 35, 150, 299, 300, 301, 3600]` seconds.
    2. `refresh-normal`: Refresh active token with healthy Central grant (`offset = 0`, `lifetime` drawn from `[60, 300, 1800, 3600]`).
    3. `refresh-clock-skew`: Refresh active token with Central `decidedAt = now + skew` drawn from `[-70, -61, -60, -10, -5, -1, 0, 1, 2, 5, 6, 10]` and `lifetime` from `[60, 3600]`.
    4. `refresh-dropped-response`: Perform healthy refresh (`active -> successor`), recording the committed rotation in the model while intentionally retaining the retired predecessor for subsequent replay tests.
    5. `replay-retired-token`: Re-present a previously retired token from `retiredTokens` (covering both `<= 300s` in-window active-successor convergence, `> 300s` out-of-window family wipe, and spent-successor reuse family wipe), with Central mode drawn from healthy, bounded skew (`+2s`), severe skew (`+10s`), or unavailable (`503`).
    6. `concurrent-refresh-race`: Dispatch two parallel `Promise.all` refreshes presenting the same active token synchronized on a `Promise.withResolvers` barrier inside `machineDecisions`; assert both return `200` with identical committed successor `refresh_token` and valid JWKS-verified JWTs.
    7. `pre-classification-db-fault`: Rename `oauthClient` to a temporary name in `try/finally`, send machine refresh, assert `503 {"error":"temporarily_unavailable"}` + numeric `Retry-After` + `Cache-Control: no-store` (never `400 invalid_grant`, never `503 sign-in-unavailable`).
    8. `commit-time-db-fault`: Install SQLite `BEFORE INSERT ON oauthRefreshToken` abort trigger in `try/finally`, send machine refresh, assert `503 {"error":"temporarily_unavailable"}` + numeric `Retry-After` + atomic rollback (predecessor still active).
    9. `signing-fault`: Temporarily corrupt `jwks.privateKey` in `try/finally`, send machine refresh, assert `503 {"error":"temporarily_unavailable"}` + numeric `Retry-After` + predecessor untouched.
    10. `central-unavailable`: Central returns HTTP `503`, assert `503 {"error":"temporarily_unavailable"}` + numeric `Retry-After` + predecessor untouched.
    11. `central-revocation`: Central returns `{ result: 'refuse', reason: { kind } }` (`enrollmentNotActive` | `superseded` | `idleExpired`) against either active token or in-window retired token; assert public `400 {"error":"invalid_grant"}` (flat public OAuth error projected by `projectMachineDeviceResponse`, with Central's refusal reason asserted at the Central responder), `oauthClient.disabled === true`, replay-triggered refusal wipes family, and subsequent refresh returns `400 {"error":"invalid_client"}`.
    12. `unknown-token-refusal`: Present an unknown refresh token for the enrolled client; assert `400 {"error":"invalid_grant"}` while active predecessor and client remain intact.
    13. `re-enroll-if-ended`: When `clientDisabled || familyWiped`, enroll a fresh machine via real `device_code` flow so remaining steps continue exercising full lifecycles.
  - **Invariants checked on EVERY step (`alwaysCheck: true` + immediate response assertions):**
    1. **No transient false-terminal errors:** No bounded skew (`<= 5s`), dropped response (`<= 300s` with active successor), concurrent race, Central `503`, severe skew, stale decision, pre-classification DB fault, commit-time DB fault, or signing fault ever yields `400 invalid_grant` or `503 sign-in-unavailable`. Every transient error yields `503 {"error":"temporarily_unavailable"}` with numeric `Retry-After` (`5`) and `Cache-Control: no-store`.
    2. **Strict terminal refusal & atomic family wipe:** `400 invalid_grant` occurs ONLY on Central refusal, out-of-window reuse (`> 300s`), spent-successor reuse, unknown token, or post-wipe token; out-of-window and spent-successor reuse atomically wipe `oauthRefreshToken` rows for `(clientId, userId)` to `[]`.
    3. **Live JWKS & TTL bounds:** Every `200 OK` passes `machineTokenResponseSchema`, verifies cryptographically via `jwtVerify` against live `GET /api/auth/jwks` with `typ: 'at+jwt'`, satisfies `1 <= exp - iat <= 3600` (`expires_in === exp - iat`), and binds `principal.enrollment_id === enrollmentId`.
    4. **Predecessor preservation & single-active-row storage invariant:** Real D1/SQLite query after every step proves: while active & un-wiped, `oauthRefreshToken` has **exactly one** row with `revoked IS NULL` (matching the model's expected active token; zero burned predecessors, zero orphan active rows); after wipe, `0` rows; after revocation, `oauthClient.disabled === true`.
- **Architecture & Taxonomy Compliance:**
  - Zero `new Date()`, zero `Date.now()`, zero `setTimeout`/`sleep`, zero `any` or unchecked casts, zero lint suppressions (`pnpm check` + `pnpm test:taxonomy` + `pnpm test:portal-architecture` must all exit `0`).

---

## 3. Deliverable 2 — Tier 5 `verify-auth` `Machine login` Upkeep

Following `/sunstack-dev:practices-verification-maintenance`:

1. **`scripts/verify-auth/machine-login.ts` (New):**
   - Self-describing entry matching `agents.ts` / `passkey-sign-in.ts` / `cli-sign-in.ts` / `organizations.ts` (header + `--help` + `verificationMain('machine-login', process.argv.slice(2))`).
2. **`scripts/verify-auth/verification-flows.ts` (Edit):**
   - Add `'machine-login'` to `flowIds`.
   - Relax `Flow.minimumCommit` to `string` (still preserving `signInVerificationBaseline` on the four existing flows; do NOT touch `verification/target-baseline.ts`).
   - Add `machine-login` flow with `minimumCommit: '1162c9df0ef475eb97287ab4d5071b320734127a'`, `adoptedSource: 'docs/specs/2026-12-02-machine-refresh-resilience.md; packages/sign-in-core/src/machine-login/machine-login-contracts.ts'`, selecting on both `cloudflare` and `node`:
     - `packages/sign-in-test-support/src/machine-device-login.host.e2e.test.ts` (browser step-up/deny + device-code approval & redemption)
     - `packages/sign-in-test-support/src/machine-refresh-resilience.host.e2e.test.ts` (V1–V6 + post-revocation refusal)
     - `packages/sign-in-test-support/src/machine-refresh-resilience.hegel.host.e2e.test.ts` (Hegel stateful machine-refresh PBT)
     with exact `requiredNames` so zero silent skips are possible.
3. **`scripts/verify-auth/verification-cli.ts` (Edit):**
   - Update `--help` copy: aggregate runs all five journeys; remove `"Machine login is future coverage, not a passing skipped journey."`; document that `machine-login` exercises browser step-up/deny + HTTP/D1/SQLite refresh resilience and stateful PBT on both hosts.
4. **`scripts/verify-auth/verification-selection.unit.test.ts` (Edit):**
   - Update expected aggregate journeys to `['passkey-sign-in', 'organizations', 'cli-sign-in', 'agents', 'machine-login']` and assert direct `'machine-login'` selection.
5. **`.agents/skills/verify-auth/references/machine-login.md` (New):**
   - Concise journey reference anchored strictly to `docs/specs/2026-12-02-machine-refresh-resilience.md` and `packages/sign-in-core/src/machine-login/machine-login-contracts.ts`: expected behavior, prerequisites, cold-start command (`pnpm exec tsx scripts/verify-auth/machine-login.ts --commit <sha>`), what each host run observes, failures that matter, and explicit gotchas/limits (controlled Central/clock; real Central & live staging/prod remain separate proof). No script copies, no run logs, no credentials, no private paths.
6. **`.agents/skills/verify-auth/SKILL.md` (Edit):**
   - Update frontmatter description to include machine login.
   - Replace `| Machine login | Future B3 protected-operation refusal after revocation | Open |` with:
     `| Machine login | Device login, machine refresh rotation, clock skew, fault handling or revocation changes | \`scripts/verify-auth/machine-login.ts\` · [machine login](references/machine-login.md) |`
   - Update `"four"` → `"five"` local journeys in prose.
   - Keep `Staging sign-in` row untouched.
   - Verify `.claude/skills/verify-auth` symlink remains `../../.agents/skills/verify-auth`.

---

## 4. Mandatory Verification & Mutation Sensitivity Targets

1. **Full repo checks (exit `0`):** `pnpm build`, `pnpm check` (`fmt:check`, `lint`, `lint:types`, `typecheck`, `test:taxonomy`, `test:portal-architecture`), `pnpm test:unit`.
2. **Real dual-host Hegel PBT + machine resilience (exit `0` on BOTH hosts):**
   - `SIGN_IN_TEST_HOST=cloudflare pnpm test:e2e:host -- packages/sign-in-test-support/src/machine-refresh-resilience.hegel.host.e2e.test.ts packages/sign-in-test-support/src/machine-refresh-resilience.host.e2e.test.ts packages/sign-in-test-support/src/machine-device-login.host.e2e.test.ts`
   - `SIGN_IN_TEST_HOST=node pnpm test:e2e:host -- packages/sign-in-test-support/src/machine-refresh-resilience.hegel.host.e2e.test.ts packages/sign-in-test-support/src/machine-refresh-resilience.host.e2e.test.ts packages/sign-in-test-support/src/machine-device-login.host.e2e.test.ts`
3. **Cold-start Tier 5 drive:** Run `pnpm exec tsx scripts/verify-auth/machine-login.ts --help` and `pnpm exec tsx scripts/verify-auth/machine-login.ts --commit <HEAD>` cold against the committed target; inspect the surviving `report.json` after cleanup confirming both `cloudflare` and `node` pass with zero leftover processes.
4. **Mutation sensitivity proof (in isolated scratch copy or restored cleanly):** Break at least two load-bearing guards (e.g., `MACHINE_TOKEN_CLOCK_SKEW_SECONDS = 0` or `MACHINE_REFRESH_REPLAY_WINDOW_SECONDS = 30` or removing the pre-classification `machineToken = true` guard) and prove the new Hegel PBT catches the defect red, then restore and prove green!
