# Verification and public-repo hygiene

Load this reference (from `<policy-revision>`) when a change touches any `*.test.ts` or `*.spec.ts`, `packages/sign-in-test-support/**`, `packages/sign-in-owner-cli/**`, `scripts/verify-auth/**`, `verification/**`, `.agents/skills/**`, `.claude/skills/**`, `.github/**`, `docs/specs/**`, `REVIEW.md`, `THIRD_PARTY_NOTICES.md`, `CLA.md`, `CONTRIBUTING.md` or any fallback path (`scripts/**`, etc.). Also load it for **any behavioral or guarded product change**, even when no test or driver file was edited.

## 1. The five-tier verification pyramid

Map the PR's behavioral claims across **all five tiers** below. For every applicable tier, require either observed proof at that real boundary or an explicit, justified N/A or named tool/platform gap. `AGENTS.md` forbids moving real-boundary coverage into a mocked layer.

| Tier | What it proves | Present on `origin/main` | Lane / run model |
| --- | --- | --- | --- |
| 1. Thin unit and component | Pure rules, projections, component rendering, and real-Chromium component states (focus, keyboard, disabled refusal, layout/overflow) | `*.unit.test.ts` / `*.unit.spec.ts` beside the module (jsdom in UI and test-support packages that already depend on it), with example cases in `packages/sign-in-core/src/machine-login/device-approval-rule.unit.test.ts`; `*.browser.unit.test.ts` in `packages/` via `@vitest/browser` `4.1.5` + `@vitest/browser-playwright` `4.1.5` (e.g., `switchboard-ui/src/primitives-browser-states.browser.unit.test.ts`, `switchboard-auth-ui/src/approvals/approvals-browser-states.browser.unit.test.ts`, `switchboard-auth-ui/src/admin/workspaces-browser-states.browser.unit.test.ts`) | `pnpm test:unit`; `pnpm test:browser` (also run in CI `E2E (node parity)`) |
| 2. Pure Hegel property tests | Rules and boundary math over generated inputs, no host | `*.hegel.unit.test.ts`, e.g., `packages/sign-in-core/src/machine-login/machine-token-policy.hegel.unit.test.ts` and `sign-in-core/src/pages/islands/passkey-sign-in-turnstile-queue.hegel.unit.test.ts` | `pnpm test:unit` |
| 3. Stateful dual-host Hegel | Generated sequences and races against real SQLite and D1 | `sign-in-test-support/src/fuzz/organization-sequences.host.e2e.test.ts` + `fuzz/organization-sequence-host.ts` (explicit two-leg loop, 50 steps × `fuzzSettings(100)`), `sign-in-test-support/src/device-redemption.hegel.host.e2e.test.ts` (`dual-storage-test-host.ts`, 100 schedules on `better-sqlite3` and `d1-workerd`) | `pnpm test:e2e:host` (single run confirming both observed legs) |
| 4. Real Chromium UI | Served pages, native input, CSP-bound islands, multistep UI flows | Playwright `1.61.1` and Bombadil `0.8.1` in `sign-in-test-support`, e.g., `m2-approvals-fixture.host.e2e.test.ts`, `native-browser-click.host.e2e.test.ts`, and `bombadil/bombadil-ui-exploration.host.e2e.test.ts` (plus `pnpm verify:sign-in:bombadil` via `scripts/verify-auth/bombadil-ui.ts`) | `pnpm test:e2e:host` |
| 5. Living journeys | The target commit cold-started in a private checkout (frozen install, build) and driven end to end | `scripts/verify-auth/*.ts` through `pnpm verify:sign-in --commit <sha>` and `.agents/skills/verify-auth/SKILL.md` | Outside CI, with a private report |

`@vitest/browser` (`pnpm test:browser`) loads raw generated `packages/sign-in-core/__generated__/sign-in.css` with fallback font metrics rather than production's font-substituted assets, so it proves component DOM, focus, keyboard, and CSS-layout behavior rather than production typography or visual screenshot acceptance. Bombadil (Tier 4) explores the signed-out sign-in page on the real local auth harness and the approvals and organization-admin surfaces as production components over fixture state (`.agents/skills/verify-auth/references/bombadil-ui-exploration.md`). Bombadil does not explore signed-in pages on the real harness. Its admin fixture omits `/machines`. The live shell mounts `/machines` when navigation permissions allow it. Require separate signed-in proof for that route. Where a plan calls for UI property or exploratory coverage beyond those surfaces, record it as a **named gap** rather than silently treating a fixture-backed run or a single scripted Playwright journey as complete.

Check:

- **Test taxonomy.** Test names follow the 9 allowed suffixes in `scripts/audit-test-taxonomy.ts`: `.unit.test.ts`, `.unit.spec.ts`, `.integration.test.ts`, `.host.e2e.test.ts`, `.deployed.e2e.test.ts`, `.vm.e2e.test.ts`, `.hermes.e2e.test.ts`, `.secrets.e2e.test.ts` or `.llm.e2e.test.ts`. `.smoke.test.ts` and `.llm.integration.test.ts` are forbidden. `*.browser.unit.test.ts` under `packages/` routes to the Vitest `browser` project (`pnpm test:browser`) and is excluded from the Node `unit` project. Integration tests never wait on wall-clock time.
- **No real time (S7).** Sign-in tests, `packages/sign-in-test-support/src/` and `scripts/verify-auth/` never read `Date.now`, a zero-argument `Date`, `performance` or real timers. Time comes from the controlled clock: `test-fixtures/controlled-node-test-clock.ts`, and the harness `/__auth-proof/set-clock` route for host suites. Every wait ends on an event. A hang-guard timeout is a finding, not a fix.
- **Host receipts by actual selector and claim.** `local-auth-harness.ts` resolves `options.host` before `SIGN_IN_TEST_HOST` and defaults to `cloudflare`:
  1. **Env-selectable dual-host suites** (`startLocalAuthHarness` without a pinned `options.host`, e.g., `machine-refresh-resilience.host.e2e.test.ts`, `people-passkey-page.host.e2e.test.ts`): run twice (`SIGN_IN_TEST_HOST=cloudflare` and `SIGN_IN_TEST_HOST=node`) and report both observed legs (CI runs only `cloudflare`).
  2. **Fixed-host suites** (pinning `options.host`, e.g., `sign-in-jwks-entry.host.e2e.test.ts` pinning `cloudflare` for a Worker service binding): re-running with `SIGN_IN_TEST_HOST=node` still executes Cloudflare. Accept the pinned leg only for that host-specific claim; never count it as Node proof or demand a nonexistent Node run for a Worker-only claim.
  3. **Self-parameterized dual-leg suites** (explicitly executing both `better-sqlite3` and `d1-workerd` storage legs in one run — whether via `dual-storage-test-host.ts` such as `device-redemption.hegel.host.e2e.test.ts` or via an explicit two-leg loop such as `fuzz/organization-sequences.host.e2e.test.ts` + `fuzz/organization-sequence-host.ts`): run once and confirm both observed legs regardless of helper filename.
  4. **Standalone loopback fixtures** (binding their own HTTP server and ignoring `SIGN_IN_TEST_HOST`, e.g., `m2-approvals-fixture.host.e2e.test.ts`): run once.
  A skipped platform case is an explicit proof gap (CONTRIBUTING.md).
- **Local proof stays local.** Local fixtures (controlled Central, Turnstile, providers and software authenticator) prove local behavior only. Deployed CSP, limiters, real providers and physical authenticators need their own observations (`verify-auth` staging reference).

## 2. Hegel campaigns, rule starvation and mutation sensitivity

**Settings.** The fuzz campaigns use `packages/sign-in-test-support/src/fuzz/fuzz-settings.ts`:

- `SIGN_IN_FUZZ_SEED`, default `20261117`;
- `derandomize: true`, `hegel.Database.disabled` and `suppressHealthCheck: [TooSlow]`;
- `maximumShrinkReplays = 15`. Once that shrink budget is spent, the report gives an unshrunk finding.

Other Hegel suites set the same deterministic options inline. Check that a new campaign does not:

- enable Hegel's database;
- drop `derandomize`;
- mask a slow generator with a broader health-check suppression.

In `packages/sign-in-test-support/src/fuzz/request-campaign.ts`, a reduced `SIGN_IN_FUZZ_CASES` run emits an `F1-reduced-run` record; regardless of whether a campaign emits that record, a reduced `SIGN_IN_FUZZ_CASES` run never satisfies any Hegel campaign. For campaigns reading `packages/sign-in-test-support/src/fuzz/fuzz-settings.ts`, the author must report `SIGN_IN_FUZZ_SEED` and the case count. For inline Hegel suites that do not import `fuzz-settings.ts` or read `SIGN_IN_FUZZ_SEED` (such as `device-redemption.hegel.host.e2e.test.ts`, which sets inline deterministic `derandomize` + `testCases: 100` per storage leg), report the inline deterministic configuration and case count instead of `SIGN_IN_FUZZ_SEED`. Deterministic example suites need neither.

**Rule starvation & campaign reachability in stateful machines.** In a `hegel.stateful.StateMachine`, each step draws one rule. A rule whose draws need a non-empty `hegel.stateful.Pool`, or a state that other rules rarely build, can run in almost no cases, reach only its refusal branch, or saturate on one side of a window. Rule-subset ("swarm") selection reaches deeper states but raises this risk for each individual rule.
- For each added or changed rule, require observations **from the configured generated campaign itself** (e.g., case notes or outcome counts recorded by the campaign at its configured `stepCount` and case count) proving generated sequences reach the claimed rules *and* their relevant accepting, time, fault and refusal boundaries.
- Standalone deterministic witnesses (such as those beside `packages/sign-in-test-support/src/fuzz/organization-sequences.host.e2e.test.ts`) are valuable targeted assertions of a specific behavior, **not** a substitute for proving campaign reachability.
- Adding rules to an existing machine dilutes every other rule's frequency; check that existing properties still reach their boundaries.

**Mutation sensitivity: static checks vs behavioral mutants.**

- Distinguish *static checks* from behavioral proof:
  - *Source-text / stored-literal checks* assert that a constant equals its literal, a config matches a snapshot, or a forbidden token is absent (`ui-architecture-gates.unit.test.ts`).
  - *AST / type-checker symbol audits* (`scripts/audit-portal-architecture.ts`) enforce scoped static structural rules (where locally declared bindings such as a parameter named `crypto` are distinct from ambient globals).
  Neither catches wrong runtime behavior on its own.
- A *behavioral mutant* leaves the literals intact and changes what the code does. The suite that claims the behavior must go red. Examples:
  - in `readMachineRefreshReplay`, removing the `rotationReplayExpiresAt.getTime() < clock.now()` expiry check should turn V5a red (`+301s`). Shrinking the behavioral window to `30s` while the stored `rotationReplayExpiresAt` stays unchanged should turn V3 red (`+35s`). Changing that `<` to `<=` moves only the exact inclusive `300s` boundary, which V3 and V5a do not test, so both stay green. A green result there shows whether some suite covers the exact boundary; it is not proof that the window works;
  - dropping `isNull(oauthRefreshToken.revoked)` in `commitMachineRefreshRotation` should turn V4 red;
  - moving the machine-candidate flag in `sign-in-http-handler.ts` after the `readMachineEnrollmentClient` await should turn the V2 classification case red;
  - emitting the Turnstile origin when `challenge === 'none'` should turn a page CSP unit test red (`better-auth/served-page-appearance.unit.test.ts` pins full policy strings). If no test goes red, report that as a proof gap.
- The repository's own mechanism is the `verify-auth` security checks. `verification/security-checks.ts` records each qualified exact edit and its expected assertion, and `verification/qualified-edits.json` carries the patch bytes. A red counts only if it fails with the exact expected assertion text at the expected matcher stack location; setup errors, a different assertion or zero tests do not count. Restoring must return to green under both host selectors (`.agents/skills/verify-auth/references/security-checks.md`). The stale-reply control supplies state-machine unit evidence in both invocations.
- For **any PR that adds or modifies a high-risk guard**, require an observed behavioral red (at least one mutant failing the expected assertion) and green restore, or run them in reviewer scratch. A behavioral claim backed only by stored-literal or static checks is Blocking.

## 3. `verify-auth` upkeep

For refactors of `sign-in-http-handler.ts`, `person-link-store.ts` or `/ws/web` preconnect, map callers to the affected suites, including `workspaces-boards-inbox`, `signed-in-spa-navigation` and `signed-in-person-link-persistence`. Inspect executed cases and host selectors for each required leg. A four-suite subset that omits an affected journey leaves a gap.

- **The table matches the drivers.** The journey table in `.agents/skills/verify-auth/SKILL.md` matches `scripts/verify-auth/*.ts` and `pnpm verify:sign-in`. A changed flow updates its row and its `references/*.md`. A new journey adds both. Each entry still accepts `--help`.
- **Open surfaces stay listed.** Never drop an open, unverified surface, and never mark it closed, when closing a different journey:
  - "Staging sign-in" stays open until BG staging exists (`references/staging.md`).
  - "Machine revocation (B3)" stays open for refusal of protected operations after revocation. The runnable "Machine login" journey covers sign-in refresh refusal. With `3600s` machine access tokens, revocation is not immediate.

  Closing either needs the shipped behavior and its journey proof in the same change.
- **Driver and baseline changes re-qualify.** A change to `verification/qualified-edits.json`, `verification/security-checks.ts`, `scripts/verify-auth/verification-assertion-anchor.ts` or a guarded test re-runs the affected controls' red and restore. A change to `verification/target-baseline.ts` affects admission for four of the five local journeys and for security controls. Machine login has its own minimum. Verify both the cold-start aggregate (`pnpm verify:sign-in --commit <sha>`) and the security controls (`scripts/verify-auth/security-checks.ts`). Missing ancestry or changed patch sites must fail, never be skipped quietly.
- **Reports stay private.** Credentials, response bodies, screenshots and raw logs stay outside Git. The safe JSON report holds no cookies, tokens, keys or provider bodies.

## 4. Public-repo hygiene

Compare performance tables, counts and screenshots with the exact PR head SHA. Distinguish software passkeys from demonstrated hardware-backed credentials. Inspect the diff, every commit message, PR body and screenshots for deployment names, even partial organization IDs, private repository terms and local hostnames.

- **Redaction across all three public surfaces.** Check **added diff lines**, **commit messages** and the **proposed PR description** (specifically including the prompt/provenance section solicited by `.github/PULL_REQUEST_TEMPLATE.md`). Run the regex scan as a lead generator AND perform **manual inspection**, because arbitrary production D1 names, private machine names or internal identifiers do not follow one fixed pattern:

  ```sh
  PATTERN='/(Users|home)/[^/ ]+/|op:/{2}|BEGIN [A-Z ]*PRIVATE KEY|\b[0-9a-f]{32}\b|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\.workers\.dev|\.ts\.net|bearer [a-z0-9._-]{20,}'
  git diff <merge-base>..<target> -U0 | grep -E '^\+' | grep -nEi "$PATTERN"
  git log --format=fuller <merge-base>..<target> | grep -nEi "$PATTERN"
  ```

  - Blocking: local paths, credential references, keys, Cloudflare account IDs, production D1 names or IDs, real deployed hostnames, real machine names, personal data, and internal agent or session identifiers in any of the three surfaces.
  - Synthetic UUIDv7 fixtures and the placeholder template `database_id` (`00000000-0000-4000-8000-000000000000`) are fine.
  - **Pre-PR branch reviews:** when reviewing a branch before a proposed PR description is supplied, record PR-description inspection as an **open hygiene check** rather than marking PR hygiene complete.
- **CLA.** The "Contributor License Agreement" section of `.github/PULL_REQUEST_TEMPLATE.md` stays verbatim (`CLA.md`, "How to Sign"; CONTRIBUTING.md). A PR body with that section removed or edited, or a diff to `CLA.md` without the maintainer, is Blocking.
- **Notices.** Copied or adapted source gets an entry in `THIRD_PARTY_NOTICES.md`, in the form of the existing Better Auth UI entry: the source at a pinned commit, the license text, the adapted files, and an inline notice in non-test files. AI-generated or copied code needs provenance (AGENTS.md "Boundaries").
- **Skill symlinks.** `.claude/skills/<name>` is a relative symlink, `../../.agents/skills/<name>`, the same form as `.claude/skills/verify-auth`. Check it:

  ```sh
  readlink .claude/skills/<name>
  [ "$(realpath .claude/skills/<name>)" = "$(realpath .)/.agents/skills/<name>" ] && echo intended-link
  ```

  An absolute target, a target outside the repository, or a copied directory instead of a link is a finding.
- **Skill files.** The frontmatter `name` matches the folder, and the `description` is a quoted trigger sentence. Examples are synthetic. Every pre-existing path, package, script or literal a skill cites must exist on `origin/main` (and self-references must resolve at `HEAD`); a citation to an unmerged branch is a finding.
- **Runtime leftovers.** `tmp/`, `dist/`, `.dev.vars`, `.env` and `.env.local` stay out of Git (`.gitignore`), and runtime evidence and screenshots go to private storage (AGENTS.md "Boundaries"). Original material is `AGPL-3.0-only` (`LICENSE`).
