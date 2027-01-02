# Verification and public-repo hygiene

Load this reference at `<policy-revision>` for `packages/sign-in-test-support/**`, `scripts/**`, `verification/**`, `.agents/skills/**`, `.claude/skills/**`, `.github/**`, `docs/**`, workspace manifests/configs, `CLA.md`, `CONTRIBUTING.md`, `THIRD_PARTY_NOTICES.md`, `REVIEW.md`, any fallback path, or **any behavioral or guarded product change**.

## 1. Proof matching the claim

General testing craft (choosing layers, writing falsifiable assertions, property-test reachability) lives in shared skills (`practices-testing`, `hegel-review`, `principle-write-tests-that-can-fail`). Check these Switchboard rules here:

- **Required CI gate vs local dual-host proof.** Required `check` CI gate runs `pnpm check` (12 gates), unit, integration, `pnpm test:browser`, 4-shard Cloudflare `e2e-host`, and focused Node parity (`ci.yml`). Because `local-auth-harness.ts` defaults to `cloudflare`, match each host receipt to its real selector:
  - **Env-selectable dual-host suites** outside CI's focused Node list: run both `SIGN_IN_TEST_HOST=cloudflare` and `SIGN_IN_TEST_HOST=node`.
  - **Fixed-host suites** (pinning `options.host`): count only for their pinned host claim.
  - **Self-parameterized dual-leg suites** (running both `better-sqlite3` and `d1-workerd` in one run) and **standalone loopback fixtures**: run once, confirming observed legs.
- **Design & feature checks.** Confirm the tests named by the design and affected [VERIFICATION.md](../../../../VERIFICATION.md#which-features-to-check) feature checks ran honestly; skipped or `notRun` rows are gaps, never passes. Local fixtures (and `@vitest/browser` fallback CSS) prove local behavior only, never hosted Cloudflare, physical authenticators, or production typography.
- **Test taxonomy & no real time (`S7`).** Follow the allowed suffixes enforced by `scripts/audit-test-taxonomy.ts` (`test-taxonomy` gate). Sign-in tests, `sign-in-test-support`, and `scripts/verify-auth/` never read `Date.now`, zero-arg `Date`, `performance`, or real timers (except per-request `AbortSignal.timeout(...)` on deployed/OTLP network requests); use controlled clocks and event barriers.
- **Falsifiable guard tests (`D192`).** Added or modified high-risk guards need behavioral positive and negative tests exercising the real runtime boundary — static/literal scans alone are Blocking. Never clone, break, recompile, and restore product code during verification or review (`D192`).

## 2. Deterministic Hegel settings

- Hegel campaigns using `packages/sign-in-test-support/src/fuzz/fuzz-settings.ts` keep `derandomize: true`, `hegel.Database.disabled`, and full case counts — a reduced `SIGN_IN_FUZZ_CASES` run never satisfies a campaign. Report `SIGN_IN_FUZZ_SEED` + case count (or inline deterministic options + case count for inline Hegel suites).

## 3. `verify-auth` upkeep

- Keep the six feature pages (`.agents/skills/verify-auth/references/feature-*.md`), the journey index ([journeys.md](../../verify-auth/references/journeys.md)), and `scripts/verify-auth/*.ts` aligned whenever a flow changes (every script keeps `--help`).
- **Open routes stay listed.** Never drop or falsely mark closed an open route in [journeys.md](../../verify-auth/references/journeys.md#routes-that-do-not-run) (`Machine revocation (B3)`, staging/website-wait routes) without shipping and proving the behavior.
- Changes to `verification/{qualified-edits.json,security-checks.ts,target-baseline.ts}` or `scripts/verify-auth/verification-assertion-anchor.ts` re-run the affected apparatus/baseline checks; reports stay in private storage.

## 4. Public-repo hygiene, CLA, notices, and skills

- **Three-surface redaction (Blocking).** Inspect added diff lines (`git diff <policy-revision>..<target> -U0`), commit messages (`git log --format=fuller <policy-revision>..<target>`), proposed PR description (record as open if reviewing a branch pre-PR), and screenshots. Run the regex scan as a lead generator **and** review manually:

  ```sh
  PATTERN='/(Users|home)/[^/ ]+/|op:/{2}|BEGIN [A-Z ]*PRIVATE KEY|\b[0-9a-f]{32}\b|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\.workers\.dev|\.ts\.net|bearer [a-z0-9._-]{20,}'
  git diff <policy-revision>..<target> -U0 | grep -E '^\+' | grep -nEi "$PATTERN"
  git log --format=fuller <policy-revision>..<target> | grep -nEi "$PATTERN"
  ```

  Block local paths, credential URIs, keys, Cloudflare account IDs, real D1 names/IDs, deployed private hostnames, real machine names, personal data, and internal session/agent IDs (synthetic test UUIDs and template placeholder `00000000-0000-4000-8000-000000000000` are fine).
- **CLA & third-party notices.** Keep the Contributor License Agreement section of `.github/PULL_REQUEST_TEMPLATE.md` verbatim (`CLA.md`), record copied/adapted code in `THIRD_PARTY_NOTICES.md`, and keep original work `AGPL-3.0-only`.
- **Skill symlinks & frontmatter.** `.claude/skills/<name>` stays a Git relative symlink `../../.agents/skills/<name>` resolving inside the repo; `SKILL.md` frontmatter `name` matches its folder and all cited paths resolve at `HEAD`.
- **Runtime leftovers.** Keep `tmp/`, `dist/`, `.dev.vars`, `.env*`, screenshots, and raw logs out of Git.
