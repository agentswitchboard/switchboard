# Switchboard contributor contract

Switchboard is a pnpm TypeScript monorepo. Read the affected package's README, contracts and permanent tests before changing it. Keep authorization decisions, runtime adapters and user interfaces in their current owning packages.

## Upgrades And Existing Data

The new system has held the owner's real sessions, messages, threads and
workspaces since 30 November 2026 (v0.1.174). Treat every store it writes as
live, on the Mac, in Sign-in (D1/SQLite), and in Central.

- **Upgrades keep existing data.** A migration doesn't drop, hide or lock out
  existing rows unless the owner approved that exact removal beforehand. Move
  what they hold first.
- **Prove it on a filled store.** Test every migration and every stricter read
  of a stored row. Fill the store as the last production release leaves it,
  using the migrations that release shipped, then upgrade it and read the rows
  back through the real reader. When one store names records in another, such as
  a thread's creator, fill and upgrade both.
- **Never edit a migration that has shipped.** Add a new one.
- **One bad record doesn't hide the good ones on display.** Return the rows that
  can be read, and report or log the ones that can't. Never use incomplete data
  to allow an action or to restore unsafe state.
- Data from 0.1.125 is not read or migrated. That was one move, finished on
  30 November 2026.

## Where This Repository Is Going

- The Router, central and sign-in are one system. Every Router enrolls with
  central, and a session is named by machine id and session id everywhere.
- Overlapping versions stay compatible during a rollout, in the order
  [RELEASE.md](RELEASE.md) sets. After that, retired request forms are refused
  with a message that says what to send.
- **No stand-ins.** Build the system the owner decided on. Don't ship an interim
  rule in its place.
- A call that shows no proof of who it is does nothing on its own. What needs the
  owner's say goes through the approval system.

## Standards

Whose standards: this repository's own. Follow [.cursor/rules/ts-rules.md](.cursor/rules/ts-rules.md), [.cursor/rules/monorepo-rules.md](.cursor/rules/monorepo-rules.md), the checked-in tool configuration, and existing package conventions. Preserve existing import aliases and test placement when editing a module. Use narrow types, explicit function parameters and return types, discriminated unions and schema-derived boundary types. Never add `any`, unchecked casts, lint suppressions or real-time sleeps to make a check pass.

**Dependency injection and portable cores (D175).** Keep domain and protocol logic portable in `sign-in-core`, `tool-host-core`, `tool-vault-core`, `tool-engine`, `tool-access` and `state-machine-core`. The Node and Cloudflare hosts and `sign-in-platform-web` inject clocks, IDs, cryptography, storage transactions and HTTP clients through ports. Keep runtime imports in those adapters.

## Boundaries

- **Post-quantum cryptography (D130, D169).** Use ML-DSA-65 (32-byte FIPS 204 seeds and explicit `alg` and `kid` headers), ML-KEM-768 in hybrid TLS 1.3 (`X25519MLKEM768`), AES-256-GCM and SHA-512, HKDF-SHA512 and HMAC-SHA512 on Switchboard-controlled surfaces. Reject new Ed25519/EdDSA, ECDSA (P-256/P-384), RSA, SHA-256 signing or integrity digests, and `ring`. Limit exceptions to documented external requirements (D169 Web Push VAPID ES256/P-256 with its mitigations, PKCE S256, DPoP `jkt` and `ath`, WebAuthn) and tracked pre-PQ2 compatibility pending removal.

- Preserve public protocol literals, exports, package names, and producer-owned fixture objects unless their contract change is explicitly agreed.
- Keep new runtime dependencies and changes to persisted formats, ownership or security boundaries subject to maintainer review.
- Keep credentials, resolved secrets, deployment-specific credential locations, personal data, runtime evidence and screenshots outside Git. Use deliberate synthetic identities and placeholders in examples.
- Preserve third-party notices and add provenance for copied or generated source; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Commands and proof

Run commands from the monorepo root with the pinned pnpm version in `package.json`. Use Node 24 or later.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm check
pnpm test:unit
pnpm test:integration
pnpm test:e2e:host
```

`pnpm check` runs the repository's quality gates. `pnpm fmt` applies formatting; `pnpm fmt:check`, `pnpm lint`, `pnpm lint:types` and `pnpm typecheck` run their individual checks. Use the existing scripts rather than adding another orchestration layer.

Unit tests use `*.unit.test.ts` or `*.unit.spec.ts`; integration tests use `*.integration.test.ts`; host proofs use `*.host.e2e.test.ts`. Units stay process-local. Real host commands, listeners, browser and process-lifecycle proof belong in the host lane with owned temporary roots and teardown. Use injected clocks and event barriers for expiry and races. Do not weaken assertions or move real-boundary coverage into a mocked layer.

The [verify-auth recipe](.agents/skills/verify-auth/SKILL.md) describes local sign-in journeys on Node and workerd, their prerequisites, evidence, and limits. Report the tested source, command, exit code and pass/fail/skip counts; name unavailable platform prerequisites. Local fixtures do not establish hosted identity or live-provider acceptance.

## Reviews, automations, and skills

Before judging any diff, every reviewer (Claude, OpenAI, Gemini or human) must load `AGENTS.md`, [REVIEW.md](REVIEW.md), [review-switchboard/SKILL.md](.agents/skills/review-switchboard/SKILL.md), and the matching references that `REVIEW.md` routes to, at the policy revision (the destination branch's commit before the change's own commits; see [Where the rules are read from](REVIEW.md#where-the-rules-are-read-from)).

- [VERIFICATION.md](VERIFICATION.md): mandatory verification checks by changed path and their recipes in [verify-auth](.agents/skills/verify-auth/SKILL.md); read by the Verifier before observing a change and the Builder before handing one over.
- [REVIEW.md](REVIEW.md): merge bar, blocking invariants, and changed-path routing to [review-switchboard](.agents/skills/review-switchboard/SKILL.md); also read by the Builder before opening a pull request or preparing proof.
- [RELEASE.md](RELEASE.md): staging cutover, production Cloudflare deploy, cross-repo wire-parity audit, GitHub release tag, and Homebrew publication steps; read by the Initiative Lead, or whoever releases, before staging, a deploy, or a release.
- [AUTOMATIONS.md](AUTOMATIONS.md): PR, main-branch, and scheduled CI coverage, evidence, and failure diagnosis (`.github/workflows/`); read by whoever reads a red check, edits CI, or checks which behavior still needs local dual-host proof.
- Keep `AGENTS.md`, `VERIFICATION.md`, `RELEASE.md`, and `AUTOMATIONS.md` brief. Follow [verify-auth](.agents/skills/verify-auth/SKILL.md) and [review-switchboard](.agents/skills/review-switchboard/SKILL.md) for verification and review procedures, and `sunstack-dev:debug-investigation` for root-cause investigation. Start failure diagnosis with the failing job logs.

## Hotfixes

- **Classify severity first:** Distinguish active production emergencies (**P0**) and urgent broken-path regressions (**P1**) from ordinary feature work.
- **Prioritize immediately for remediation:** Start a P0/P1 hotfix at once, ahead of other work.
- **Ground truth before edits:** Inspect live runtime state, logs, and the owning code path, and capture a minimal reproduction of the failing behavior before changing code.
- **Surgical scope with real proof:** Keep the change bounded to the root cause without greenfield ceremony or unrelated cleanup. Preserve independent review ([REVIEW.md](REVIEW.md)) and real-path verification of the failing reproduction ([VERIFICATION.md](VERIFICATION.md), [verify-auth](.agents/skills/verify-auth/SKILL.md)).
- **Deploy immediately once verified:** Deploy the hotfix immediately as soon as it is verified to work and solve the issue, following [RELEASE.md](RELEASE.md) for cross-repo wire parity, staging Chromium proof, and ordered production cutover, and verify the reproduction passes on the deployed runtime before closing.

## Contributions

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CLA.md](CLA.md). Keep the CLA assent section in the pull request template intact. This source tree contains no automatic publishing workflow; staging cutovers and production deploys follow the standing promotion process in [RELEASE.md](RELEASE.md) (§0.1): once every required gate and staging proof pass, promote end-to-end without pausing to ask per release.
