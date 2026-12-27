# Switchboard contributor contract

Switchboard is a pnpm TypeScript monorepo with an existing uv Python SDK. Read the affected package's README, contracts and permanent tests before changing it. Keep authorization decisions, runtime adapters and user interfaces in their current owning packages.

## Where this repository is going

<!-- TODO: remove this section after the production change-over. It is here because agents kept designing and building against the old system. -->

- **One new system.** Switchboard sign-in, central and the Router are being rebuilt as one new system. Every Router enrolls with central, and nothing works without central. Production stays on the released version until the maintainer declares one change-over, and that is not close. Build the system first.
- **A clean start.** The change-over starts the new system on empty state. Old stored state is moved somewhere safe as a backup at that time, and new code never reads it.
- **What not to design or write:**
  - a migration of old stored data, or a reader for an old stored form;
  - a remembered old identity: a machine is identified only by its machine ID, and the former installation identity is refused;
  - a door that still accepts an old request form;
  - a test or proof that a store made by an older build upgrades.

  A database migration only has to apply to an empty store.
- **Change once.** Wires and doors change once. The old form is refused with a message saying what to send instead: no backward compatibility, no shim, no flag.
- **The change-over itself.** Don't design or build the backup, the install or the enrollment procedure until the maintainer asks for it.
- **Nothing installed matters.** Nothing built here is deployed to production before the change-over, and testing happens on a new staging installation. Don't weigh a design by what it would cost a Router or service that is already installed: its identities, stored data and request forms are left behind. When stored data makes you want to preserve it, or to ask what happens to it across the change-over, the answer is already here: it is left behind.
- **No stand-ins.** When work needs something that is decided and not yet built (the approval system, central's half of a call), build that thing's first complete component and hold the step that depends on it. Don't invent an interim rule that lets the step work without it, and don't ask the maintainer to choose among such rules. Build by components; each component is complete.
- **Unproven calls.** A call that shows no proof of who it is does nothing on its own. What needs the maintainer's say goes through the approval system, and nothing is deployed until the approval system works with central.
- **Approvals, built whole.** That includes sign-in's half: a person's signed way to list, read and answer. Building by components sets the order of the work; it doesn't make a smaller system acceptable.
- **The maintainer's words, 22 November 2026:** "I kept saying cut over, what did you carry over?"; "Just build the approval system or some part to fit. Please don't do shortcuts"; "Don't repeat same mistakes with keeping old stuff and worrying about backward compatibility"; "Build the whole thing".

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

Run commands from the monorepo root with the pinned pnpm version in `package.json`. Use Node 24 or later and uv for Python.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm check
pnpm test:unit
pnpm test:integration
pnpm python:test:host
pnpm test:e2e:host
```

`pnpm check` runs the repository's quality gates. `pnpm fmt` applies formatting; `pnpm fmt:check`, `pnpm lint`, `pnpm lint:types` and `pnpm typecheck` run their individual checks. Use the existing scripts rather than adding another orchestration layer.

Unit tests use `*.unit.test.ts` or `*.unit.spec.ts`; integration tests use `*.integration.test.ts`; host proofs use `*.host.e2e.test.ts`. Units stay process-local. Real host commands, listeners, browser and process-lifecycle proof belong in the host lane with owned temporary roots and teardown. Use injected clocks and event barriers for expiry and races. Do not weaken assertions or move real-boundary coverage into a mocked layer.

The [verify-auth recipe](.agents/skills/verify-auth/SKILL.md) describes local sign-in journeys on Node and workerd, their prerequisites, evidence, and limits. Report the tested source, command, exit code and pass/fail/skip counts; name unavailable platform prerequisites. Local fixtures do not establish hosted identity or live-provider acceptance.

## Reviews, automations, and skills

Before judging any diff, every reviewer (Claude, OpenAI, Gemini or human) must load `AGENTS.md`, [REVIEW.md](REVIEW.md) and the entire [review-switchboard](.agents/skills/review-switchboard/SKILL.md) skill, including its references, from the destination commit before the change's own commits (`<policy-revision>`). Follow “Where the rules are read from” in that copy of `REVIEW.md`.

- Read [VERIFICATION.md](VERIFICATION.md) to match changed paths to mandatory verification checks and their recipes in [verify-auth](.agents/skills/verify-auth/SKILL.md).
- Read [REVIEW.md](REVIEW.md) before opening a PR, preparing proof, or reviewing a diff. It defines the merge bar, blocking invariants, and changed-path routing to the checklists in [review-switchboard](.agents/skills/review-switchboard/SKILL.md). For PR review, follow REVIEW.md "Where the rules are read from".
- Read [RELEASE.md](RELEASE.md) before any staging cutover, production Cloudflare deploy, cross-repo wire-parity audit, GitHub release tag, or Homebrew publication.
- Read [AUTOMATIONS.md](AUTOMATIONS.md) when checking CI, investigating a PR or nightly failure, editing `.github/workflows/`, or deciding which evidence PR CI supplies and which behavior still needs local dual-host proof.
- Keep `AGENTS.md`, `VERIFICATION.md`, `RELEASE.md`, and `AUTOMATIONS.md` brief. Follow [verify-auth](.agents/skills/verify-auth/SKILL.md) and [review-switchboard](.agents/skills/review-switchboard/SKILL.md) for verification and review procedures, and `sunstack-dev:debug-investigation` for root-cause investigation. Start failure diagnosis with the failing job logs.

## Hotfixes

- **Classify severity first:** Distinguish active production emergencies (**P0**) and urgent broken-path regressions (**P1**) from ordinary feature work.
- **Contain blast radius on P0:** Pause unrelated work that depends on the broken surface before building the fix so active work does not compound the failure.
- **Ground truth before edits:** Inspect live runtime state, logs, and the owning code path, and capture a minimal reproduction of the failing behavior before changing code.
- **Surgical scope with real proof:** Keep the change bounded to the root cause without greenfield ceremony or unrelated cleanup. Preserve independent review ([REVIEW.md](REVIEW.md)) and real-path verification of the failing reproduction ([VERIFICATION.md](VERIFICATION.md), [verify-auth](.agents/skills/verify-auth/SKILL.md)).
- **Coordinated rollout:** Follow [RELEASE.md](RELEASE.md) for cross-repo wire parity, staging Chromium proof, and ordered production cutover, and verify the reproduction passes on the deployed runtime before closing.

## Contributions

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CLA.md](CLA.md). Keep the CLA assent section in the pull request template intact. This source tree contains no automatic publishing workflow; staging cutovers and production deploys follow the standing promotion process in [RELEASE.md](RELEASE.md) (§0.1): once every required gate and staging proof pass, promote end-to-end without pausing to ask per release.
