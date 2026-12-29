# Reviewing Switchboard changes

This file tells any reviewer (agent or person) where to read the rules, which areas a diff touches, and which local rules block a merge. It adds repository criteria to [AGENTS.md](AGENTS.md), [.cursor/rules/ts-rules.md](.cursor/rules/ts-rules.md), and [.cursor/rules/monorepo-rules.md](.cursor/rules/monorepo-rules.md); per-area depth lives in [`.agents/skills/review-switchboard/SKILL.md`](.agents/skills/review-switchboard/SKILL.md).

## What review is here

Switchboard ships the sign-in service (Cloudflare workerd + D1 and Node + SQLite), the split-origin `app.` Worker, the web UI, the tool portal and OAuth broker, the composer proxy, and the owner CLI. Review checks that a change matches its adopted design and owner decisions, obeys the local rules below, and carries real proof for what it claims. Running live feature checks belongs to [`verify-auth`](.agents/skills/verify-auth/SKILL.md).

## Where the rules are read from

The rules are read from the destination branch at the commit before the change's own commits, never from the change, and the review names the source it read.

[AGENTS.md](AGENTS.md#reviews-automations-and-skills) adopts this rubric and its loaded files at that policy revision (never through candidate worktree links):

- `AGENTS.md` and `REVIEW.md`;
- `.agents/skills/review-switchboard/SKILL.md` and `.agents/skills/review-switchboard/references/*.md`.

**Edits to the rubric** (adopted in [AGENTS.md](AGENTS.md#reviews-automations-and-skills)): a change that edits `AGENTS.md`, `REVIEW.md`, or `.agents/skills/review-switchboard/**` is graded by the rubric as it stood at the policy revision and reported as a change to the rules.

## Routing

List touched paths with `git diff --no-renames --name-only <policy-revision>..<target>` and apply every matching row.

`check` is the required CI gate on `main` (`.github/workflows/ci.yml`) and runs `pnpm check` (all 12 static/build/contract/lint/typecheck gates), `pnpm test:unit`, `pnpm test:integration`, `pnpm test:browser`, 5-shard Cloudflare `e2e-host`, and focused Node parity (`machine-refresh-resilience`, `people-record-faults`, `people-passkey-sign-in`, `management-boundaries`, `workspace-member-candidate`, `self-hosted-node-stack-smoke`). Authors do not duplicate hand receipts for checks `check` already runs: report **`check` CI gate green on this commit**, plus any affected `SIGN_IN_TEST_HOST=node` host suites outside CI's focused Node list, the tests named by the design, affected [VERIFICATION.md](VERIFICATION.md#which-features-to-check) feature checks, and deciding UI frames when visual behavior changes.

| Area & changed paths | What to read (at the policy revision) | Proof the author supplies |
| --- | --- | --- |
| **Portable cores, sign-in, dual hosts, app Worker, owner CLI & Wrangler templates:** `packages/state-machine-core/**`, `packages/tool-vault-core/**`, `packages/sign-in-core/**`, `packages/sign-in-platform-web/**`, `packages/sign-in-host-cloudflare/**`, `packages/sign-in-host-node/**`, `packages/app-host-cloudflare/**`, `packages/sign-in-owner-cli/**`, `**/wrangler*.jsonc` | [dual-host-and-auth.md](.agents/skills/review-switchboard/references/dual-host-and-auth.md) (and [ui-portal-and-architecture.md](.agents/skills/review-switchboard/references/ui-portal-and-architecture.md) for `packages/sign-in-core/src/pages/**` or package boundaries) | `check` CI gate green; affected `SIGN_IN_TEST_HOST=node` runs for env-selectable suites outside CI's focused Node subset; filled-store upgrade test on migrations or stricter stored-row reads; behavioral positive and negative tests for changed guards (`D192`); affected [VERIFICATION.md](VERIFICATION.md#which-features-to-check) feature checks |
| **Web UI, design system, approvals UI & demo:** `packages/sign-in-core/src/pages/**`, `packages/switchboard-ui/**`, `packages/switchboard-genui/**`, `packages/switchboard-auth-ui/**`, `packages/switchboard-ui-demo/**`, `packages/oauth-approval-ui/**`, `packages/tool-access-ui/**` | [ui-portal-and-architecture.md](.agents/skills/review-switchboard/references/ui-portal-and-architecture.md) and [ui-taste-review.md](.agents/skills/review-switchboard/references/ui-taste-review.md) | `check` CI gate green; affected UI unit/browser/host suites (`SIGN_IN_TEST_HOST=node` + `cloudflare` where dual-host); `pnpm verify:sign-in:ui-taste --engine both` when a rendered change reaches its six journeys, or surface-matched deciding frames otherwise; affected feature checks |
| **Composer proxy & assistant grounding:** `packages/composer-proxy/**` | [ui-portal-and-architecture.md](.agents/skills/review-switchboard/references/ui-portal-and-architecture.md#5a-cmdk-focus-grounding-and-evals) (including outbound privacy) | `check` CI gate green; composer unit/hardening tests; live intent eval when prompt, schema, or grounding changes; [Assistant feature check](.agents/skills/verify-auth/references/feature-assistant.md) |
| **Portal SDK, config contracts, tool portal & OAuth broker:** `packages/agent-portal-sdk/**`, `packages/config-contracts/**`, `packages/tool-access/**`, `packages/tool-engine/**`, `packages/tool-host-core/**`, `packages/tool-host-node/**`, `packages/tool-host-cloudflare/**`, `packages/oauth-broker/**`, `packages/oauth-broker-contracts/**`, `tests/**` | [ui-portal-and-architecture.md](.agents/skills/review-switchboard/references/ui-portal-and-architecture.md) (and [dual-host-and-auth.md](.agents/skills/review-switchboard/references/dual-host-and-auth.md) for Wrangler templates or D130) | `check` CI gate green (includes `portal-contracts`, `portal-exports`, `portal-architecture`); affected package/harness tests and [self-hosted pair](.agents/skills/verify-auth/references/self-hosted-pair.md) when `tool-host-node` changes |
| **Verification, test support, skills, CI, manifests & docs:** `packages/sign-in-test-support/**`, `scripts/**`, `verification/**`, `.agents/skills/**`, `.claude/skills/**`, `.github/**`, `docs/**`, `pnpm-lock.yaml`, `package.json`, `tsconfig*.json`, `.oxlintrc.json`, `.oxfmtrc.json`, `vitest*.ts`, `CLA.md`, `CONTRIBUTING.md`, `THIRD_PARTY_NOTICES.md`, `REVIEW.md`, `VERIFICATION.md`, `RELEASE.md`, `AGENTS.md`, `AUTOMATIONS.md` | [verification-and-hygiene.md](.agents/skills/review-switchboard/references/verification-and-hygiene.md) | `check` CI gate green; affected script/harness/host checks; CLA verbatim check, `.claude/skills/*` symlink check, and three-surface public hygiene scan |
| **Any other path** | [verification-and-hygiene.md](.agents/skills/review-switchboard/references/verification-and-hygiene.md) (and the next relevant reference) | Smallest check deciding the change's claim plus three-surface public hygiene check |

## Core blocking invariants

These repository-wide rules come from [AGENTS.md](AGENTS.md) and adopted owner decisions:

- **Upgrades keep existing data; no stand-ins.** Never drop, hide, or lock out existing rows without explicit owner approval; never edit a shipped migration; prove migrations and stricter stored-row reads on a store filled as the last production release leaves it; one bad record must not hide good ones on display. No stand-ins for approvals or Central; no `0.1.125` readers or migrations.
- **Dual-host parity and atomic writes.** workerd + D1 and Node + SQLite must produce the same status, body, headers, and stored effects. Multi-statement writes run atomically through `platform.runAtomically` (`transaction: false` on D1). Keep sign-in server-core (`S6`) and tests/verification (`S7`) free of ambient time and sleeps; generated IDs are UUIDv7 (`S12`).
- **Portable cores (`D175`) and post-quantum cryptography (`D130`, `D169`, `D174`).** Keep portable core packages free of host drivers and ambient clocks/entropy. Use ML-DSA-65 (32-byte FIPS 204 seeds, explicit `alg`/`kid`), hybrid TLS 1.3 `X25519MLKEM768`, AES-256-GCM, and SHA-512/HKDF-SHA512/HMAC-SHA512 (exact exceptions in `AGENTS.md`). Guard dependent D1 writes with attempt-bound `op_id` checks and prevent key resurrection with `restore_epoch`.
- **Machine login resilience.** A passing fault never ends a machine's enrollment: transient/internal faults on machine-classified `/api/auth/oauth2/token` requests return `503 temporarily_unavailable` with `Cache-Control: no-store` and numeric `Retry-After`, never terminal `400 invalid_grant` or `503 sign-in-unavailable`. Refresh rotation commits atomically with at most one active successor, Central refusals stay flat `400 {"error":"invalid_grant"}`, and machine access tokens keep their own TTL separate from person/agent tokens (`machine-token-policy.ts` and its tests own the exact seconds).
- **Fail-closed staging, split-origin `app.` Worker, and zero-SSR CSP.** Staging options and Turnstile-disabled modes fail closed on custom and production domains (`D17`; widening requires explicit owner approval). `app-host-cloudflare` stays stateless (no D1/DO bindings), authenticates through `AuthBff`, enforces OAuth2/PKCE/step-up, host-only `__Host-` AEAD cookies, same-origin CSRF wall, and canonical `returnTo`. Pages stay zero-SSR with CSP built solely by `pageContentSecurityPolicy`.
- **UI craft, state ownership, and outbound privacy.** Judge rendered UI changes screenshots-first against the accepted design (`ui-taste-review.md`, separate Working and Quality verdicts). Keep `V7` (no new React effect hooks), one `PersonLinkStore` + TanStack Query ownership (`person-link-query-factories.ts` owns query defaults), `UI-C1`–`UI-C4` and Layer 1 shared controls, phone zoom lock (except `/machines`), Cmd+K focus/grounding, unavailable != empty, Approvals truthfulness, and zero raw approval `offer.title`/command/`sessionId` leaking into outbound `composer-proxy` model requests.
- **Strict TypeScript, Zod, tests, and public hygiene.** No `any`, unchecked `as`, or new lint suppressions; parse boundaries with Zod (`zod@4`). Keep generated manifests synced (`portable-contract-schema-manifest.json`, `.gen.ts` provenance). Tests must be able to fail for the wrong behavior without breaking product code (`D192`). Keep secrets, account/database IDs, private machine names, and local paths out of diff, commit messages, PR body, and screenshots; keep `.github/PULL_REQUEST_TEMPLATE.md`'s CLA section verbatim and `THIRD_PARTY_NOTICES.md` accurate.

## Local rules

Repository-wide local rule:

- **Handle:** `PROOF-REQUIRED`
  - **Trigger:** Any diff whose changed paths match a routing row above that owes proof beyond the required `check` CI gate (an affected `SIGN_IN_TEST_HOST=node` suite outside CI's focused Node subset, a filled-store upgrade test on a migration or stricter stored-row read, a `composer-proxy` live intent eval when prompt/schema/grounding changes, deciding UI frames covering the touched states, a self-hosted pair check on `tool-host-node`, or an affected [VERIFICATION.md](VERIFICATION.md#which-features-to-check) feature check).
  - **Check:** Confirm the author's proof report supplies a passing run (command, exit code, counts, or deciding full-resolution frames) for every check owed by every matched routing row, or an explicit owner waiver for an omitted run with the real programs. Block any omitted required check even when named as a gap or accepted by the Lead; do not block changes whose matched rows owe no extra proof or that honestly report out-of-scope limits (such as hosted Cloudflare edge or physical iOS) no matched row requires.
  - **Source:** Owner decision, 28 December 2026 (writing down a gap is not enough for a required proof check; only the owner waives a run with the real programs), [AGENTS.md](AGENTS.md#commands-and-proof), [VERIFICATION.md](VERIFICATION.md#what-the-verification-receipt-must-contain); past misses `700f4a58` → `371675c1`/`5e5c6aaa` and `3311fc3c` → `daece07e`.
  - **Insufficient:** Naming a required check as a `"named gap"`, `"Lead accepted"`, `"will run in nightly/staging"`, or `notRun`/`skipped`; green `check` CI alone when a matched row owes an additional local Node, UI-frame, filled-store, or live-eval check; or scripted/waiting-only runs standing in for a live-model eval or touched state that the matched row requires.
  - **Retire:** When every check owed by the routing table runs in a required pre-merge CI gate proven to fail on the omitted case (recorded failing run plus branch protection), or when the owner changes the waiver policy.

Area local rules (six-part format: **Handle**, **Trigger**, **Check**, **Source**, **Insufficient**, **Retire**) live in the reference loaded by the routing table above:

- Design system & Layer 1 controls: `UI-DS-TOKENS`, `UI-CONFIRM-TIERS`, `UI-SHARED-CONTROLS` ([ui-portal-and-architecture.md §4a](.agents/skills/review-switchboard/references/ui-portal-and-architecture.md#4a-settled-design-system-and-layer-1-controls))
- Signed-in state, Suspense & bundle budgets: `UI-EFFECT-BAN`, `UI-TANSTACK-OWNERSHIP`, `UI-SUSPENSE-PRELOAD`, `UI-BUNDLE-BUDGETS` ([ui-portal-and-architecture.md §4b](.agents/skills/review-switchboard/references/ui-portal-and-architecture.md#4b-react-effect-ban-personlinkstore-tanstack-and-bundle-budgets))
- Assistant & Approvals UI: `UI-CMDK-CONTRACT`, `UI-APPROVALS-HONESTY`, `UI-APPROVALS-COLDLOAD` ([ui-portal-and-architecture.md §5a–§5b](.agents/skills/review-switchboard/references/ui-portal-and-architecture.md#5a-cmdk-focus-grounding-and-evals))
- Advisory watch items (non-blocking until adopted): `UI-COMP-01a`, `UI-COMP-01b` ([ui-taste-review.md](.agents/skills/review-switchboard/references/ui-taste-review.md#watch-items-advisory--not-part-of-the-quality-verdict-until-adopted))

## What the author's proof report contains

- Tested commit SHA and confirmation that **`check` CI gate is green** on that commit (or exact local equivalents plus any unrun platform gap).
- For dual-host changes, exact commands, exit codes, and pass/fail/skip counts for affected `SIGN_IN_TEST_HOST=node` runs outside CI's focused Node subset (matched to each suite's real selector: env-selectable vs fixed-host vs self-parameterized vs loopback).
- The tests named by the design, affected [VERIFICATION.md](VERIFICATION.md#which-features-to-check) feature/component checks, and deciding full-resolution UI frames when visual behavior changes.
- Every unrun prerequisite or skipped check named honestly as a gap (`notRun` or skipped is never a pass).

## Not findings (intentional patterns)

Do not report these unless the change breaks their stated condition:

- `transaction: false` in `authorization-fenced-adapter.ts` (required because D1 has no interactive transactions).
- `new Date(value)` in sign-in server-core converting host-supplied timestamps.
- `ws://` central origins and `turnstile.kind: 'local'` strictly on loopback hosts (schema refuses both elsewhere).
- Controlled-clock advances (`useControlledSignInClock()`, `/__auth-proof/set-clock`) in host suites — they are clock steps, not sleeps.
- The existing commented `oxlint-disable-next-line no-await-in-loop` in `scripts/run-check-gate.ts`.
- Flat `400 {"error":"invalid_grant"}` dropping Central's internal `reason` on the machine token endpoint.
- `ownerFleetCliClientId` returning ordinary `503 sign-in-unavailable` on `/api/auth/oauth2/token` faults (only machine-classified requests use `503 temporarily_unavailable`).

## Severity

**Blocking.** Merge waits until fixed or waived by the owner:

- The change does not do what it is for, or breaks something that a person or agent uses.
- Breaks a core blocking invariant above, `AGENTS.md`, or a public contract literal.
- Allows a passing fault to return terminal `400 invalid_grant`/`invalid_client` or `503 sign-in-unavailable` on a machine-classified request, or allows refresh rotation to leave zero or two active successors.
- Causes Cloudflare and Node host behavior to diverge, or omits an affected host leg the claim relies on.
- Weakens a test so it cannot fail for the wrong behavior, or omits a required proof check without an owner waiver (`PROOF-REQUIRED`).
- Drops or falsely closes an open route in `.agents/skills/verify-auth/references/journeys.md` without proof.
- Claims UI readiness with Quality `FAIL` or `UNKNOWN`, adds a React effect hook / unapproved effect-ban exception, or breaks Layer 1 / Layer 3A isolation.
- Leaks any secret, private identifier, machine name, or local path across diff, commit messages, PR body, or screenshots, or edits the verbatim CLA section.

**Non-blocking.** Record it; does not block merge:

- Naming, comment, or readability improvements that leave behavior and contracts unchanged.
- Optional extra tests that no stated claim depends on.
- Documentation drift outside the changed surface unless it hides a Blocking defect.

"I would write it differently" is not a finding. Every finding names `path:line`, its rule/source, and the wrong behavior or exposure.
