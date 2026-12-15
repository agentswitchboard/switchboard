# Reviewing Switchboard changes

This file lists what a reviewer of a `switchboard-public` pull request must check: which lenses and proof gates each changed path triggers, the invariants that block a merge, and how to grade a finding.

It adds criteria to [AGENTS.md](AGENTS.md), [.cursor/rules/ts-rules.md](.cursor/rules/ts-rules.md) and [.cursor/rules/monorepo-rules.md](.cursor/rules/monorepo-rules.md); it does not replace them. The per-area checklists are in the repo-local skill [.agents/skills/review-switchboard/SKILL.md](.agents/skills/review-switchboard/SKILL.md). The commissioned review procedure (for agents, `role-reviewer`) still chooses the checks and owns the report. Report any conflict between that procedure and this file instead of settling it quietly.

## Where the rules are read from

The rules are read from the destination branch at the commit before the change's own commits, never from the change, and the review names the source it read.

- **What the rubric loads.** `REVIEW.md`, `.agents/skills/review-switchboard/SKILL.md` and `.agents/skills/review-switchboard/references/*.md`, all read at that commit (the `<policy-revision>`) and never through the candidate worktree's relative links: a pull request must not lower its own bar. Source: [AGENTS.md](AGENTS.md) "Reviews, automations, and skills", which makes this file and `review-switchboard` the review rubric.
- **Edits to the rubric.** A change that edits `REVIEW.md` or `.agents/skills/review-switchboard/**` is graded by the rubric as it stood at the commit named above and reported as a change to the rules. Source: the carried sentence above and [AGENTS.md](AGENTS.md) "Reviews, automations, and skills".

## How to use it

1. List the changed paths using the commissioned `<merge-base>` and `<target>` revision IDs: `git diff --no-renames --name-only <merge-base>..<target>` (derive `<merge-base>` via `git merge-base origin/main <target>` when not explicitly supplied; do not rely on ambient `HEAD`). `--no-renames` emits both old and new paths on a cross-package move so the source package's lenses and gates are never dropped.
2. Match every changed path to its row in the routing table (using the fallback row for any other path), and collect every lens and proof gate those rows name. Behavioral or guarded product changes trigger the verification reference and affected security-check red/restore checks even when no test or driver file changed.
3. Open the cited source on `<target>` before claiming a finding. Cite `path:line`, the rule it breaks and the wrong behavior that results.
4. Grade each finding with the severity criteria below. Treat a missing proof gate as a finding, not as a pass.

Deep checklists, loaded at the commit the rules are read from (`git show <policy-revision>:<path>`) by surface:

- [dual-host-and-auth.md](.agents/skills/review-switchboard/references/dual-host-and-auth.md) covers workerd + D1 and Node + SQLite parity, machine-refresh resilience, fail-closed staging and Wrangler templates.
- [ui-portal-and-architecture.md](.agents/skills/review-switchboard/references/ui-portal-and-architecture.md) covers package ownership, the 12 check gates, zero-SSR and CSP, approvals/R14, client error states, strict TypeScript and Zod, and the Python SDK.
- [verification-and-hygiene.md](.agents/skills/review-switchboard/references/verification-and-hygiene.md) covers the five-tier verification pyramid, Hegel campaign reachability and mutation sensitivity, `verify-auth` upkeep, and public-repo hygiene.

## Routing: changed path → lenses → proof gates

All rows also need `pnpm check` (12/12 gates; see below) and the AGENTS.md test lanes that the change touches. Behavioral or guarded product changes also load `verification-and-hygiene.md` and affected security-check red/restore checks even if no test file changed.

| Changed path | Review lenses | Proof gate the author must report |
| --- | --- | --- |
| `packages/sign-in-core/**` | Dual-host parity; injected clock, ids and atomics (`platform.clock`, `platform.ids`, `platform.runAtomically`); machine-refresh resilience; staging fail-closed; zero-SSR and CSP (`src/pages/**`); approvals/R14 isolation | `pnpm test:unit`, `pnpm test:integration`, and affected `pnpm test:e2e:host` suites by actual host selector (env-selectable `startLocalAuthHarness` ×2 on `cloudflare` and `node`; self-parameterized dual-leg suites once confirming both storage legs; fixed-host suites only for their host-specific claim). Changed runnable journeys also need their `verify-auth` entry; guarded paths need red/restore |
| `packages/sign-in-host-cloudflare/**` | D1 session `withSession('first-primary')` and `createD1AtomicRunner` (`src/sign-in-database.ts`); a public template with placeholders only (`wrangler.example.jsonc`) | Package unit tests, and the `cloudflare` host leg of affected `packages/sign-in-test-support` suites (or Worker-pinned suites for Worker-only claims) |
| `packages/sign-in-host-node/**` | Listener pre-route precedence in the body-bearing branch after head validation and `GET`/`HEAD` bypass (declared `Content-Length` `413` → `Upgrade` exempted to shared route `403` → repeated mint `Content-Type` `(request.headersDistinct['content-type']?.length ?? 0) > 1` `415` → streamed body `413`, before `person-link-mint-route.ts`); staging entry on a loopback listener, with direct loopback or trusted Tailscale Serve ingress; startup guards (`src/sign-in-node-host.ts`) | `src/*.integration.test.ts` in the package, and the `node` host leg |
| `packages/sign-in-owner-cli/**` | `cli-architecture` gate (Optique CLI boundaries); owner CLI fleet and sign-in protocol; no server-side rules | `cli-architecture` gate, package unit/integration tests, and `scripts/verify-auth/cli-sign-in.ts` when CLI sign-in changes |
| `packages/sign-in-platform-web/**` | Host-supplied Web capability primitives (`createWebSignInCapabilities`: clock, UUIDv7 per S12, Web Crypto, deadlines) injected into `sign-in-core` | `pnpm check` (`build`, `typecheck`, `portal-architecture`) and affected caller suites (e.g., `packages/sign-in-host-node/src/sign-in-database.integration.test.ts`, `packages/sign-in-test-support/src/node-proof-store.integration.test.ts`) |
| `packages/switchboard-ui/**`, `packages/switchboard-genui/**` | Layer 1 (`switchboard-ui`) and Layer 2 (`switchboard-genui`) directional boundaries; `@shadcn/lint` rules set to `error` in `.oxlintrc.json` | `packages/switchboard-auth-ui/src/ui-architecture-gates.unit.test.ts`, `packages/switchboard-ui/src/shadcn-lint-gate.host.e2e.test.ts` |
| `packages/switchboard-auth-ui/**` | Layer 3A is presentation only (no `tool-access-ui`, `fetch(`, `localStorage`, `document.cookie`, `better-auth` or `sign-in-core`); approvals schema and R14 isolation; no mock data standing in for a failed API call | `src/ui-architecture-gates.unit.test.ts`, `src/approvals/m2-approvals.unit.test.ts`, `pnpm test:browser` for all Layer 3A component suites (approvals, admin, boards, machines), Chromium `packages/sign-in-test-support/src/m2-approvals-fixture.host.e2e.test.ts` (standalone loopback fixture, run once when approvals or shell-coupled approval surfaces change) |
| `packages/switchboard-ui-demo/**` | Private prototype and demo fixture state only; never imported by a production package; no mock fallback leaking into production UI | `pnpm check` (`build`, `lint`, `typecheck`), an explicit source/manifest grep (`git grep 'switchboard-ui-demo' <target> -- 'packages/*/src/**' 'packages/*/package.json'`) plus manual import-graph check confirming no production package imports the demo (`ui-architecture-gates.unit.test.ts` covers UI layer and R14 gates, not a demo-package ban) |
| `packages/composer-proxy/**` | Stateless constrained JSON Schema decoding & Anthropic compiled-grammar budget (`SWITCHBOARD_TASK_PROVIDER_JSON_SCHEMA`); fail-closed NDJSON frame streaming (`emitter-frame-flusher.ts`); prompt-injection & untrusted-data isolation; no secrets or ambient credentials | `pnpm check`, `packages/composer-proxy/src/composer-proxy.unit.test.ts`, `packages/composer-proxy/src/composer-proxy-hardening.unit.test.ts`, plus live staging smoke when upstream schema, prompt rules or stream parsing change |
| `packages/agent-portal-sdk/**` | Portable contract source of truth; the generated Python `contracts.py` and `portable-contract-schema-manifest.json` must not drift | `portal-contracts`, `portal-exports` and `portal-architecture` gates; `pnpm python:test:host` when a contract changes |
| `packages/config-contracts/**` | Config compiler and Zod schemas; portable boundary rules | Package unit tests and `packages/config-contracts/src/oauth-config-examples.integration.test.ts` |
| `packages/tool-*/**`, `packages/oauth-*/**` | Packed closure and ownership boundaries (`scripts/verify-tool-*-closure.ts`, `scripts/tool-*-architecture.unit.test.ts`); legacy `tool-access-ui` boundary (`ui-architecture-gates.unit.test.ts` and AGENTS.md boundaries); `oauth-approval-ui` zero-SSR and legacy-copy boundary; tool-host template placeholders | `portal-exports` gate (packed access, engine and host-node closures), package tests |
| `packages/sign-in-test-support/**` | Five-tier verification pyramid; Hegel settings (`src/fuzz/fuzz-settings.ts` or inline deterministic options) and campaign reachability; no real clock or timers (S7) | Match suite selector: env-selectable `startLocalAuthHarness` ×2 (`cloudflare`, `node`); fixed-host suites only for their pinned host claim; self-parameterized dual-leg suites once confirming both storage legs; standalone loopback fixtures once; `fuzz-settings.ts` campaigns report `SIGN_IN_FUZZ_SEED` + case count, inline Hegel suites report inline deterministic config + case count (neither for deterministic examples) |
| `scripts/verify-auth/**` | S7 test time scope in `scripts/audit-portal-architecture.ts`; the journey table in `.agents/skills/verify-auth/SKILL.md` stays true | `pnpm verify:sign-in --commit <sha>` or the affected journey; red/restore for security checks |
| `verification/security-checks.ts`, `verification/qualified-edits.json` | Security-control inventory, patch bytes and assertion anchors | `scripts/verify-auth/security-checks.ts` exact red and green restore under both host selectors. The stale-reply control supplies unit evidence in both invocations |
| `verification/target-baseline.ts` (and other `verification/**`) | Shared cold-start minimum baseline consumed by four of the five local journeys and by security controls. Machine login has its own minimum in `scripts/verify-auth/verification-flows.ts` | Cold-start aggregate (`pnpm verify:sign-in --commit <sha>`) and `scripts/verify-auth/security-checks.ts` admission/re-qualification |
| `.agents/skills/**`, `.claude/skills/**` | Portable frontmatter; public-safe text; `.claude/skills/<name>` relative symlink inside the repo; open journeys stay listed; proposed rubric edits reviewed against base rubric | Symlink resolution check; redaction + manual review across diff, commit messages and PR body |
| `python/**` | Only package root is `python/agent-vm-agent-portal-sdk`; `contracts.py` is generated, never hand-edited; no new Python package root or dependency without agreement | `pnpm python:fmt:check`, `pnpm python:lint`, `pnpm python:typecheck`, `pnpm python:test:host` |
| `pnpm-lock.yaml`, `package.json`, `tsconfig*.json` (root or package) | Manifest–lockfile match (`--frozen-lockfile`); `check:zod` and `check:package-versions`; maintainer review for new runtime dependencies (AGENTS.md "Boundaries"); explicit agreement for tsconfig/tooling changes (monorepo rules) | `pnpm check` (`package-versions`, `zod-version`, `typecheck`); note any added runtime dependency |
| `docs/specs/**` | Governing obligation, contract literals and public-repo redaction; cross-check against accompanying code and verification oracles | `pnpm check`; redaction + manual review; verify cited anchors match target source |
| `.github/**`, `CLA.md`, `CONTRIBUTING.md`, `THIRD_PARTY_NOTICES.md`, `REVIEW.md` | CI workflow parity; verbatim CLA lock in `.github/PULL_REQUEST_TEMPLATE.md`; third-party provenance; proposed rubric policy review against base rubric and `AGENTS.md` | `pnpm check`; `scripts/ci-workflow.unit.test.ts` for CI changes; CLA verbatim check; redaction + manual review |
| `scripts/**` and any other changed path (fallback) | Universal hygiene (`pnpm check`, redaction, no stand-ins/carry-over); inspect affected check gates and tests; identify the next relevant lens — never leave a changed path silently unchecked | `pnpm check`, affected `scripts/*.unit.test.ts`, and any proof required by the next lens |

`pnpm check` runs `scripts/run-check-gate.ts`. Its three phases run in order and stop after the first failing phase, so a passing report reads `check gate: 12 passed, 0 failed`. The 12 gates are `build`, `cli-architecture`, `package-versions`, `zod-version`, `test-taxonomy`, `portal-architecture`, `portal-exports`, `portal-contracts`, `lint`, `format`, `type-aware-lint` and `typecheck`. Fewer than 12 total gates reported (`passed + failed < 12`) means a phase never ran (for example, `11 passed, 1 failed` ran all three phases).

CI's E2E job runs `pnpm exec vitest run --config vitest.config.ts --project e2e-host` in three shards without setting `SIGN_IN_TEST_HOST` (see [.github/workflows/ci.yml](.github/workflows/ci.yml)). Because `local-auth-harness.ts` resolves `options.host` before `SIGN_IN_TEST_HOST` and defaults to `cloudflare`, a green CI run does not prove the Node host for env-selectable `startLocalAuthHarness` suites, and re-running a fixed-host suite (pinning `options.host`, e.g., `sign-in-jwks-entry.host.e2e.test.ts`) with `SIGN_IN_TEST_HOST=node` still executes Cloudflare.

## Generated, pinned and synced files

- `python/agent-vm-agent-portal-sdk/src/agent_vm_agent_portal_sdk/contracts.py` and `packages/agent-portal-sdk/portable-contract-schema-manifest.json` are generated by `pnpm generate:portal-contracts` from `packages/agent-portal-sdk/src/portable-contracts/` and `scripts/templates/portal-contracts/contracts.py.template`. A hand edit is a finding; the `portal-contracts` gate (`--check-clean`) catches drift.
- `pnpm-lock.yaml` installs with `--frozen-lockfile`. A lockfile change must match a deliberate `package.json` change, and a new runtime dependency needs maintainer review (AGENTS.md "Boundaries").
- `check:zod` (`scripts/check-zod-version.ts`) bans `zod@3.x` resolution in `pnpm-lock.yaml` and bans `zod-to-json-schema` imports/dependencies (use `z.toJSONSchema()`). Workspace manifests currently declare `4.4.3` or `^4.4.3`, and `packages/sign-in-core/package.json` declares `"provider-zod": "npm:zod@4.6.5"` (restricted to Better Auth device field declarations by `scripts/provider-zod-boundary.unit.test.ts`). Publishable `@agent-collaboration/` npm packages and `python/agent-vm-agent-portal-sdk` share one version (`check:package-versions`).
- `*.gen.ts`, `dist/` and `tmp/` are gitignored (`.gitignore`), with one intentional tracked exception: `packages/sign-in-core/src/central-link/generated/central-sign-in.gen.ts`, guarded by `packages/sign-in-core/src/central-link/generated/central-sign-in-provenance.unit.test.ts`. Deployment-specific Wrangler configuration stays out of Git as a review requirement (the only tracked Wrangler files are the two `wrangler.example.jsonc` templates and one local test-helper fixture under `packages/tool-host-cloudflare/src/deployed-checks/`).

## Core blocking invariants

Each of these points to source on `origin/main`. The skill's references hold the full checklists.

### Runtime and hosts

- **Both hosts behave alike.** workerd + D1 and Node + SQLite give the same status, body, headers and stored effects for the same request.
- **Core holds no runtime.** `packages/sign-in-core` never imports a runtime, storage driver or host package (`portal-architecture` audit, U23). Hosts inject `SignInPlatform` (`clock`, `ids`, `crypto`, `deadlines`, `runAtomically`).
- **Writes are atomic without transactions.** D1 has no interactive transactions, so `authorization-fenced-adapter.ts` sets `transaction: false` and every multi-statement write goes through `platform.runAtomically`. That is `createD1AtomicRunner` on workerd and a SQLite transaction on Node.
- **No ambient time or randomness.** Sign-in server-core (`packages/sign-in-core/src` server modules, S6) uses `Date` only as `new Date(value)` with no ambient runtime globals. Sign-in tests, `packages/sign-in-test-support` and `scripts/verify-auth/` never read `Date.now`, a zero-argument `Date` or real timers (S7). UUIDs are v7 only (S12). Every wait ends on an event, never on a sleep. A network request to a deployed site may use a per-request deadline.

### Machine login

- **A transient fault never ends an enrollment.** For **machine-classified** requests on `/api/auth/oauth2/token` — `DEVICE_CODE_GRANT_TYPE` (`urn:ietf:params:oauth:grant-type:device_code`), provisional pre-lookup non-`ownerFleetCliClientId` `refresh_token` candidates while `readMachineEnrollmentClient` is in flight, and confirmed enrolled machine `refresh_token` grants — skew, signing, storage, release-fence and pre-classification faults return `503 {"error":"temporarily_unavailable"}` with `Cache-Control: no-store` and a numeric `Retry-After` defaulting to `5` (`machine-device-response.ts` preserves a valid numeric upstream `retry-after` and inserts `5` when absent or discarded; the pre-classification fallback emits exact `5`). Once `readMachineEnrollmentClient` succeeds with no matching enrollment, `sign-in-http-handler.ts` clears the candidate flag so ordinary unenrolled refreshes stay non-machine; `ownerFleetCliClientId` and non-machine callers retain ordinary `503 sign-in-unavailable`. Machine-classified requests never return `400 invalid_grant` or `503 sign-in-unavailable` for transient faults.
- **Refresh rotation is atomic.** The handler signs and pre-validates before mutating refresh-family rotation state (retiring the predecessor, recording replay, conditionally inserting the successor in one `runAtomically` batch); independently authorized Central-directed client disable writes (`machine-token-contributor.ts`) are distinct from rotation state. Concurrent refreshes converge on exactly one active successor. Reuse outside the `300s` replay window wipes the whole family.
- **Refusals stay flat.** A Central refusal is released as flat `400 {"error":"invalid_grant"}` (`machine-device-response.ts`). Central's reason never leaves the server.
- **The constants have one home.** `machine-token-policy.ts`: `5s` forward skew, `60s` redemption window, `3600s` machine access TTL, `2_592_000s` refresh TTL, `300s` replay window, default `Retry-After` of `5s`. Person and agent tokens stay at `accessTokenSeconds` (at most `300`).

### Staging, pages and approvals

- **Staging stays closed in production.** `isStagingVerificationIssuer` admits canonical loopback origins, default-port HTTPS Worker origins and the two-label HTTPS tailnet origins approved in D17. Review the exact issuer and ingress rules in [dual-host-and-auth.md](.agents/skills/review-switchboard/references/dual-host-and-auth.md#3-fail-closed-staging-options). The entry requires an explicit opt-in, a separate staging credential and an exact request origin. Production configuration refuses an accidental staging credential. Any staging-only option must fail closed on custom and production domains. Changes to the eligible origins require explicit owner approval.
- **Pages are zero-SSR with a strict CSP.** `pageContentSecurityPolicy` (`pages/page-document.tsx`) names `https://challenges.cloudflare.com` only when `challenge === 'turnstile'`, and adds the one exact `centralWebSocketOrigin`, never a scheme wildcard.
- **Approvals stay out of sign-in-core.** The M2 approvals routes, components and flags stay out of `packages/sign-in-core/src` until approvals/R14 (`ui-architecture-gates.unit.test.ts`).

### Repository contract

- **No stand-ins and no carry-over.** Per AGENTS.md: no migration or reader for old stored data, no shim for an old request form, no interim rule standing in for the approval system or Central.
- **Strict TypeScript and Zod.** No `any`, no unchecked `as` cast, and no lint suppression added to make a check pass. Boundary types are derived from schemas.
- **Public-repo hygiene.** No secrets, credential references, account or database identifiers, machine names or local paths across added diff lines, commit messages or the proposed PR description (including its prompt/provenance section). Manual review is required alongside regex scans; record PR-description inspection as open when reviewing a branch before a PR body exists. The Contributor License Agreement section of `.github/PULL_REQUEST_TEMPLATE.md` stays verbatim. `THIRD_PARTY_NOTICES.md` records any copied source.

## What the author's proof report must contain

- The tested commit, each command, its exit code and its pass/fail/skip counts (AGENTS.md "Commands and proof").
- The `pnpm check` summary line, showing `12 passed, 0 failed`.
- Explicit treatment of all five verification pyramid tiers (observed proof at each applicable boundary, or a justified N/A or named tool/platform gap), plus observed behavioral red and green restore for any added or modified high-risk guard.
- Host receipts matched to the suite's actual selector and claim: env-selectable `startLocalAuthHarness` suites report both `SIGN_IN_TEST_HOST=cloudflare` and `SIGN_IN_TEST_HOST=node` runs; fixed-host suites (pinning `options.host`, e.g., `sign-in-jwks-entry.host.e2e.test.ts`) count only for their pinned host claim; self-parameterized dual-leg suites (running both `better-sqlite3` and `d1-workerd` in one run, whether via `dual-storage-test-host.ts` or an explicit loop like `fuzz/organization-sequences.host.e2e.test.ts`) report one run confirming both legs; standalone loopback fixtures (such as `m2-approvals-fixture.host.e2e.test.ts`) report one run.
- For Hegel campaigns using `packages/sign-in-test-support/src/fuzz/fuzz-settings.ts`, `SIGN_IN_FUZZ_SEED`, case count and campaign-recorded reachability observations (a reduced `SIGN_IN_FUZZ_CASES` run does not satisfy any Hegel campaign). For inline Hegel suites that do not import `fuzz-settings.ts` or read `SIGN_IN_FUZZ_SEED` (such as `device-redemption.hegel.host.e2e.test.ts`, using inline deterministic `derandomize` + `testCases: 100` per storage leg), report the inline deterministic configuration and case count, not `SIGN_IN_FUZZ_SEED`. Deterministic example suites need neither.
- Every unavailable prerequisite (workerd, Chromium, Python, or absent test tools) named as a proof gap, not left out.

## Not findings (intentional patterns)

Do not report these unless the change breaks their stated condition:

- `transaction: false` in the fenced adapter. It is required because D1 has no interactive transactions.
- `new Date(value)` in sign-in server-core, which converts a time the host supplied.
- `ws://` central origins, which are allowed only on a loopback host, and `turnstile.kind: 'local'`, which is allowed only with a loopback issuer. The configuration schema refuses both otherwise.
- Controlled-clock moves in host suites. `useControlledSignInClock()` (`test-fixtures/controlled-node-test-clock.ts`) and the harness `/__auth-proof/set-clock` route (used, for example, by `advanceSignInClock` in `machine-refresh-resilience.host.e2e.test.ts`) move the controlled clock; they are not sleeps.
- The existing commented `oxlint-disable-next-line no-await-in-loop` in `scripts/run-check-gate.ts`. Only a new suppression added to make a check pass is a finding.
- The token endpoint dropping Central's `reason`. That flat refusal is the documented machine contract.
- The owner-CLI control (`ownerFleetCliClientId`) returning ordinary `503 sign-in-unavailable` on `/api/auth/oauth2/token` faults (`sign-in-http-handler.ts`, verified by V2 in `machine-refresh-resilience.host.e2e.test.ts`). Only machine-classified requests use `503 temporarily_unavailable`.

## Worked routing examples

- **`1162c9d` (#37), machine refresh resilience.** The paths are under `packages/sign-in-core/src/{better-auth,machine-login,response-release,storage}`, `packages/sign-in-test-support` and `docs/specs/2026-12-02-machine-refresh-resilience.md`. They route to the machine-login invariants, dual-host parity and spec alignment. The required proof is explicit five-tier accounting (observed proof at applicable tiers, justified N/A or named tool/platform gaps), the deterministic `machine-refresh-resilience.host.e2e.test.ts` oracles V1–V6 on both `cloudflare` and `node` legs (no Hegel seed/case count applies), the unit suites beside each edited module, and observed behavioral red + green restore for the changed high-risk machine pre-classification and refresh guards. At #37 the open "Machine login" row tracked B3. The current table has a runnable "Machine login" journey and a separate open "Machine revocation (B3)" row. The "Machine revocation (B3)" row stays Open.
- **`93fd608` (#38), M2 approvals inbox.** The paths are under `packages/switchboard-auth-ui/src/approvals`, `packages/switchboard-ui-demo`, `packages/sign-in-test-support` (both the standalone Chromium `m2-approvals-fixture.host.e2e.test.ts` and the dual-host `people-passkey-page.host.e2e.test.ts`), `packages/sign-in-test-support/{package.json,tsconfig.json}` and `pnpm-lock.yaml`. They route to Layer 3A, approvals/R14, demo ownership, manifest–lockfile match and tsconfig agreement. The fixture data must stay in `test-fixtures/` and the demo package; `people-passkey-page.host.e2e.test.ts` takes both host legs while `m2-approvals-fixture.host.e2e.test.ts` runs once. AGENTS.md "Boundaries" gates new **runtime** dependencies; the six dev dependencies added to private `sign-in-test-support` are reviewed for exact manifest–lockfile match rather than as a runtime-dependency gate.

## Severity

**Blocking.** The merge waits until it is fixed or an owner decision is cited.

- It breaks a core invariant above, the AGENTS.md "Where this repository is going" rules or a public contract literal.
- A machine-token path can return terminal `400 invalid_grant` or `invalid_client` for a transient or internal fault. Or a rotation can leave zero active successors, or more than one.
- One host diverges from the other, or a dual-host leg was not run and the claim relies on it.
- A test cannot fail for the wrong behavior it claims to catch, or an assertion was weakened or moved into a mocked layer.
- A `verify-auth` journey changed and its entry was not updated. Or an open surface (for example B3 revocation) was dropped or marked closed without proof.
- A secret, private identifier or local path appears in the diff, commit messages or proposed PR description (including its prompt section), or the CLA section was changed.
- `pnpm check` does not report `12 passed, 0 failed`, or a required proof command is not reported.

**Non-blocking.** Record it; it can be fixed later.

- Naming, comment or readability improvements that leave behavior and contracts unchanged.
- An extra test or proof tier that would add confidence but that no stated claim depends on.
- Documentation drift outside the changed surface.

"I would write it differently" is not a finding. Every finding names its source anchor and its consequence.
