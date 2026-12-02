# Verification and public-repo hygiene

Load this reference when a change touches any test, `packages/sign-in-test-support/**`, `scripts/verify-auth/**`, `verification/**`, `.agents/skills/**`, `.claude/skills/**`, `docs/specs/**`, `THIRD_PARTY_NOTICES.md`, `CLA.md`, `CONTRIBUTING.md` or `.github/PULL_REQUEST_TEMPLATE.md`. Also load it when a sign-in behavior claim depends on proof that lives in those places.

## 1. The five-tier verification pyramid

Map each behavioral claim in the PR to the lowest tier that can catch its wrong behavior *at the real boundary*. Then check that the reported proof reaches that tier. AGENTS.md forbids moving real-boundary coverage into a mocked layer.

| Tier | What it proves | Where it lives on `origin/main` | Lane |
| --- | --- | --- | --- |
| 1. Thin unit and component | Pure rules, projections and view rendering in process | `*.unit.test.ts` beside the module; jsdom in the UI and test-support packages that already depend on it | `pnpm test:unit` |
| 2. Pure Hegel property tests | Rules over generated inputs, no host | `*.hegel.unit.test.ts`, for example `sign-in-core/src/machine-login/device-approval-rule.hegel.unit.test.ts` and `sign-in-core/src/pages/islands/passkey-sign-in-turnstile-queue.hegel.unit.test.ts` | `pnpm test:unit` |
| 3. Stateful dual-host Hegel | Generated sequences and races against real SQLite and D1 | `sign-in-test-support/src/fuzz/organization-sequences.host.e2e.test.ts` (`hegel.stateful.runAsync`, 50 steps × `fuzzSettings(100)`), `sign-in-test-support/src/device-redemption.hegel.host.e2e.test.ts` (100 schedules on `better-sqlite3` and `d1-workerd`) | `pnpm test:e2e:host` on both legs |
| 4. Real Chromium UI | Served pages, native input, CSP-bound islands | Playwright `1.61.1` in `sign-in-test-support`, for example `m2-approvals-fixture.host.e2e.test.ts` and `native-browser-click.host.e2e.test.ts` | `pnpm test:e2e:host` |
| 5. Living journeys | The target commit cold-started in a private checkout (frozen install, build) and driven end to end | `scripts/verify-auth/*.ts` through `pnpm verify:sign-in --commit <sha>` and `.agents/skills/verify-auth/SKILL.md` | Outside CI, with a private report |

What this base does not have: `@vitest/browser` and Bombadil are not dependencies. The fuzz README lists Bombadil coverage as not established. Adding either changes the test toolchain and manifests, so it requires manifest–lockfile review and agreement on any workspace test-config change. Until then, tier 1 runs under the `unit` project and tier 4 runs under Playwright.

Check:

- **Test taxonomy.** Test names follow the 9 allowed suffixes in `scripts/audit-test-taxonomy.ts`: `.unit.test.ts`, `.unit.spec.ts`, `.integration.test.ts`, `.host.e2e.test.ts`, `.deployed.e2e.test.ts`, `.vm.e2e.test.ts`, `.hermes.e2e.test.ts`, `.secrets.e2e.test.ts` or `.llm.e2e.test.ts`. `.smoke.test.ts` and `.llm.integration.test.ts` are forbidden. Integration tests never wait on wall-clock time.
- **No real time (S7).** Sign-in tests, `packages/sign-in-test-support/src/` and `scripts/verify-auth/` never read `Date.now`, a zero-argument `Date`, `performance` or real timers. Time comes from the controlled clock: `test-fixtures/controlled-node-test-clock.ts`, and the harness `/__auth-proof/set-clock` route for host suites. Every wait ends on an event. A hang-guard timeout is a finding, not a fix.
- **Both host legs.** `startLocalAuthHarness` suites must be invoked twice, with `SIGN_IN_TEST_HOST=cloudflare` and `SIGN_IN_TEST_HOST=node` (CI runs only the default, `cloudflare`). Parameterized `dual-storage-test-host.ts` suites (such as `device-redemption.hegel.host.e2e.test.ts`) exercise both `better-sqlite3` and `d1-workerd` storage legs in a single run without setting `SIGN_IN_TEST_HOST`. Standalone loopback fixtures that bind their own local HTTP server and ignore `SIGN_IN_TEST_HOST` (such as `m2-approvals-fixture.host.e2e.test.ts`) need only a single run. A skipped platform case is an explicit proof gap (CONTRIBUTING.md).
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

**Rule starvation in stateful machines.** In a `hegel.stateful.StateMachine`, each step draws one rule. A rule whose draws need a non-empty `hegel.stateful.Pool`, or a state that the other rules rarely build, can run in almost no cases, or reach only its refusal branch. Rule-subset ("swarm") selection reaches deeper states but raises this risk for each individual rule. For each added or changed rule, ask for evidence that it reaches its *accepting* branch at the configured `stepCount` and case count. Case notes, an outcome count or a targeted example all qualify. Adding rules to an existing machine dilutes every other rule's frequency; check that the old properties are still exercised.

**Mutation sensitivity: stored literal vs behavior.**

- A *stored-literal check* asserts that a value or source token equals what is written. Examples: a constant compared to its own literal, a snapshot of a configuration, or the source-text scans in `ui-architecture-gates.unit.test.ts` and `scripts/audit-portal-architecture.ts`. These catch edits to the literal. They do not catch wrong behavior.
- A *behavioral mutant* leaves the literals intact and changes what the code does. The suite that claims the behavior must go red. Examples:
  - in `readMachineRefreshReplay`, removing the `rotationReplayExpiresAt.getTime() < clock.now()` expiry check should turn V5a red (`+301s`). Shrinking the behavioral window to `30s` while the stored `rotationReplayExpiresAt` stays unchanged should turn V3 red (`+35s`). Changing that `<` to `<=` moves only the exact inclusive `300s` boundary, which V3 and V5a do not test, so both stay green. A green result there shows whether some suite covers the exact boundary; it is not proof that the window works;
  - dropping `isNull(oauthRefreshToken.revoked)` in `commitMachineRefreshRotation` should turn V4 red;
  - moving the machine-candidate flag in `sign-in-http-handler.ts` after the `readMachineEnrollmentClient` await should turn the V2 classification case red;
  - emitting the Turnstile origin when `challenge === 'none'` should turn a page CSP unit test red (`better-auth/served-page-appearance.unit.test.ts` pins full policy strings). If no test goes red, report that as a proof gap.
- The repository's own mechanism is the `verify-auth` security checks. `verification/security-checks.ts` records each qualified exact edit and its expected assertion, and `verification/qualified-edits.json` carries the patch bytes. A red counts only if it fails with the exact expected assertion text at the expected matcher stack location; setup errors, a different assertion or zero tests do not count. Restoring must return to green on both hosts (`.agents/skills/verify-auth/references/security-checks.md`).
- When a PR claims a new guard, ask for its red and restore, or run them in reviewer scratch. A behavioral claim backed only by stored-literal checks is Blocking.

## 3. `verify-auth` upkeep

- **The table matches the drivers.** The journey table in `.agents/skills/verify-auth/SKILL.md` matches `scripts/verify-auth/*.ts` and `pnpm verify:sign-in`. A changed flow updates its row and its `references/*.md`. A new journey adds both. Each entry still accepts `--help`.
- **Open surfaces stay listed.** Never drop an open, unverified surface, and never mark it closed, when closing a different journey:
  - "Staging sign-in" stays open until BG staging exists (`references/staging.md`).
  - "Machine login" stays open for the future B3 refusal of protected operations after revocation. With `3600s` machine access tokens, revocation is not immediate.

  Closing either needs the shipped behavior and its journey proof in the same change.
- **Driver changes re-qualify.** A change to `qualified-edits.json`, `verification/security-checks.ts`, `scripts/verify-auth/verification-assertion-anchor.ts` or a guarded test re-runs the affected controls' red and restore. Missing ancestry or changed patch sites must fail, never be skipped quietly.
- **Reports stay private.** Credentials, response bodies, screenshots and raw logs stay outside Git. The safe JSON report holds no cookies, tokens, keys or provider bodies.

## 4. Public-repo hygiene

- **Redaction.** Grep the added lines and inspect every hit; a hit is a lead, not automatically a finding:

  ```sh
  git diff "$(git merge-base origin/main HEAD)" -U0 | grep -E '^\+' \
    | grep -nEi '/(Users|home)/[^/ ]+/|op:/{2}|BEGIN [A-Z ]*PRIVATE KEY|\b[0-9a-f]{32}\b|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\.workers\.dev|\.ts\.net|bearer [a-z0-9._-]{20,}'
  ```

  - Blocking: local paths, credential references, keys, Cloudflare account IDs, production D1 names or IDs, real deployed hostnames, real machine names, personal data, and internal agent or session identifiers.
  - Synthetic UUIDv7 fixtures and the placeholder template `database_id` (`00000000-0000-4000-8000-000000000000`) are fine.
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
