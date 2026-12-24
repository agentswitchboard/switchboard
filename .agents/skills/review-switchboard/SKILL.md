---
name: review-switchboard
description: "Repository review criteria for switchboard-public diffs and PRs: route changed paths to dual-host, machine-login, staging, UI, portal, verification and public-hygiene checks. Use with the commissioned review procedure; not for verifying behavior (verify-auth)."
---

# Review a Switchboard change

Every reviewer (Claude, OpenAI, Gemini or human) must load the full rubric from `<policy-revision>` before judging a diff. Use the commit defined in [Where the rules are read from](../../../REVIEW.md#where-the-rules-are-read-from) and report its SHA.

- **Who owns what.** The commissioned review procedure (for agents, `role-reviewer`) keeps check selection, reviewer independence and the final report. This skill, [REVIEW.md](../../../REVIEW.md) and `.agents/skills/review-switchboard/references/*.md` are extra source criteria for that procedure. They are read where `REVIEW.md` "Where the rules are read from" says: from the destination branch at the commit before the change's own commits, never from the change, and the review names the source it read. That commit is the `<policy-revision>`.
- **Conflicts.** When this skill, `REVIEW.md`, AGENTS.md and the commissioned procedure disagree, report the conflict and the sources on each side. Do not settle it quietly.
- **Running proofs.** Running journeys belongs to `verify-auth` ([../verify-auth/SKILL.md](../verify-auth/SKILL.md)). This skill judges whether the reported proof covers the claim.

## Inputs

- The commissioned `<target>` revision ID and `<merge-base>` revision ID (derive `<merge-base>` via `git merge-base origin/main <target>` when not explicitly supplied; never rely on ambient `HEAD`).
- The **entire governing rubric** read at the `<policy-revision>` (`git show <policy-revision>:<path>`): `AGENTS.md`, `REVIEW.md`, `.agents/skills/review-switchboard/SKILL.md`, and `.agents/skills/review-switchboard/references/*.md`. Never load governing checklists through candidate worktree relative links.
  - If `<target>` edits `AGENTS.md`, `REVIEW.md` or `.agents/skills/review-switchboard/**`, review those edits as **proposed policy** against the base rubric and `AGENTS.md`, together with the governing commission or specification. A candidate cannot lower its own bar.
- `.cursor/rules/ts-rules.md` and `.cursor/rules/monorepo-rules.md`.
- The author's proof report (commands, exit codes, counts, observed host legs, named gaps) and public metadata (commit messages and proposed PR description; record PR description as open if not yet supplied).

## Workflow

1. **List the surface.** Run `git diff --no-renames --name-only <merge-base>..<target>` (`--no-renames` emits both old and new paths on a cross-package move so the source package's lenses and gates are never dropped), then match every changed path to every matching row in `REVIEW.md` (using the fallback row for any other path so zero paths go silently unchecked).
2. **Apply every matching checklist.** Read references with `git show <policy-revision>:.agents/skills/review-switchboard/references/<file>`.

   | Changed surface | Load |
   | --- | --- |
   | `packages/state-machine-core/**`, `packages/tool-vault-core/**` or any signing, key, TLS, JWT, ticket or digest change | [Host isolation and cryptography](references/dual-host-and-auth.md) and [package ownership](references/ui-portal-and-architecture.md) |
   | `packages/composer-proxy/**` and approval card or command changes | [Sensitive data at the model boundary](references/ui-portal-and-architecture.md) |
   | `packages/sign-in-core/**` (other than `src/pages/**`), `packages/sign-in-host-cloudflare/**`, `packages/app-host-cloudflare/**` (§1 Wrangler templates, §4 and §5), `packages/sign-in-host-node/**`, `packages/sign-in-owner-cli/**`, `packages/sign-in-platform-web/**`, Wrangler templates | [references/dual-host-and-auth.md](references/dual-host-and-auth.md) |
   | `packages/sign-in-core/src/pages/**`, `packages/switchboard-ui/**`, `packages/switchboard-auth-ui/**`, `packages/switchboard-genui/**`, `packages/switchboard-ui-demo/**`, `packages/agent-portal-sdk/**`, `packages/config-contracts/**`, `packages/tool-*/**` (including legacy `tool-access-ui`), `packages/oauth-*/**`, `python/**`, root or package `pnpm-lock.yaml`, `package.json`, `tsconfig*.json` | [references/ui-portal-and-architecture.md](references/ui-portal-and-architecture.md) |
   | `packages/sign-in-core/src/pages/**`, `packages/switchboard-ui/**`, `packages/switchboard-genui/**`, `packages/switchboard-auth-ui/**`, `packages/switchboard-ui-demo/**`, `packages/oauth-approval-ui/**` | [UI taste and craft](references/ui-taste-review.md) |
   | Any `*.test.ts` or `*.spec.ts`, `packages/sign-in-test-support/**`, `packages/sign-in-owner-cli/**`, `scripts/verify-auth/**`, `verification/**`, `.agents/skills/**`, `.claude/skills/**`, `.github/**`, `docs/specs/**`, `REVIEW.md`, `CLA.md`, `CONTRIBUTING.md`, `THIRD_PARTY_NOTICES.md`, or the catch-all fallback (`scripts/**` and any other changed path) | [references/verification-and-hygiene.md](references/verification-and-hygiene.md) |

   **Behavioral or guarded product changes always load `references/verification-and-hygiene.md` and trigger affected behavioral negative-control proof checks even when no test or driver file was edited.**
3. **Rebuild the obligation.** Find the governing spec or owner decision in the PR body, `docs/specs/` or the linked issue. Write down what must be true afterwards. The author's checklist is evidence, not the obligation.
4. **Open the source on `<target>`** for every check you apply. A path, literal or test named in a reference must still exist at `<target>`. If it moved, follow it; if it is gone, that is a finding or a stale rule to report.
5. **Check the proof against the claim:**
   - `pnpm check` shows `12 passed, 0 failed` (fewer than 12 total gates reported means a phase never ran).
   - Map behavioral claims across **all five verification pyramid tiers**: require observed proof at each applicable real boundary, or an explicit, justified N/A or named tool/platform gap (do not silently accept jsdom or a single scripted Playwright journey where a governing plan requires real-browser component or UI property coverage).
   - Route host receipts by the suite's actual selector and claim (`local-auth-harness.ts` resolves `options.host` before `SIGN_IN_TEST_HOST`, defaulting to `cloudflare`): env-selectable `startLocalAuthHarness` suites ran twice (`SIGN_IN_TEST_HOST=cloudflare` and `SIGN_IN_TEST_HOST=node`); fixed-host suites (pinning `options.host`, e.g., `sign-in-jwks-entry.host.e2e.test.ts`) count only for their pinned host claim (never as Node proof); self-parameterized dual-leg suites (executing both `better-sqlite3` and `d1-workerd` in one run, via `dual-storage-test-host.ts` or an explicit loop like `fuzz/organization-sequences.host.e2e.test.ts`) ran once confirming both legs; standalone loopback fixtures (such as `m2-approvals-fixture.host.e2e.test.ts`) ran once.
   - Hegel campaigns reading `src/fuzz/fuzz-settings.ts` report `SIGN_IN_FUZZ_SEED`, case count and campaign-recorded reachability observations (reduced `SIGN_IN_FUZZ_CASES` never satisfies a campaign; standalone witnesses do not substitute for campaign reachability); inline Hegel suites that do not import `fuzz-settings.ts` or read `SIGN_IN_FUZZ_SEED` (such as `device-redemption.hegel.host.e2e.test.ts`) report their inline deterministic options (`derandomize`, `testCases`) and case count; deterministic example suites need neither.
   - Every added or modified high-risk guard has direct behavioral positive and negative-control tests exercising the real runtime boundary; a test that only compares a stored literal is not proof of behavior (do not run manual code-mutation/restore loops per `sunstack-dev:practices-verification` Step 5 and `initiative/D192`).
   - Every unavailable prerequisite or missing test tool is named as a gap.
6. **Grade the finding** with the `REVIEW.md` severity criteria. Each finding carries:
   - its `path:line` on `<target>`;
   - the rule and the source it comes from (`REVIEW.md` section, reference item, `AGENTS.md` line, spec row);
   - the wrong behavior or exposure that results;
   - Blocking or Non-blocking.
7. **Report the checked and the unchecked surface** in the commissioned report format: what each reference covered, what you could not run or open (including PR description if not yet supplied), and any conflict between sources.

## Evidence rules

- On each correction, reopen the changed lines, their callers and affected proofs at the new target. Check for new failures even when the original finding closes. Treat actual credential disclosure and staging controls that escape their authorized scope as Blocking.

- Cite only source on `<target>` or `<merge-base>`. Never cite a file from an unmerged branch as existing.
- Keep the evidence classes apart:
  - Source-text token scans (`ui-architecture-gates.unit.test.ts`) prove token absence over scanned files.
  - TypeScript AST / type-checker symbol audits (`scripts/audit-portal-architecture.ts`) enforce scoped static structural rules (locally declared bindings such as a parameter named `crypto` are distinct from ambient globals), not behavioral runtime proof.
  - Behavioral suites (`machine-refresh-resilience.host.e2e.test.ts`) prove what requests and storage do at runtime.
  Do not offer one evidence class as another.
- Local fixtures (controlled Central, Turnstile, providers, software authenticator, injected clock) prove local behavior only. Hosted Cloudflare, real providers and physical authenticators need separate proof (`verify-auth`, "staging" reference).
- Keep review scratch, logs and receipts outside Git. Quote no secrets, tokens, cookies, account identifiers or local paths in findings.

## Keep the criteria current

For signing and freshness, a successful login alone cannot prove stale credentials fail. Retire a manual check only with its protocol path or a required gate that rejects the same stale or unauthorized operation.

`REVIEW.md` and these references quote live literals. When a diff changes one of the sources below, the same PR must update the matching criteria. Otherwise report the review criteria as stale; that is a Non-blocking finding unless it hides a Blocking one.

| If the diff changes | Re-check |
| --- | --- |
| `packages/sign-in-core/src/central-link/generated/central-sign-in.gen.ts` or its producer | Check `central-sign-in-provenance.unit.test.ts` and the tracked contracts in `references/dual-host-and-auth.md` §1 |
| `packages/sign-in-core/src/person-link/generated/central-person-link.gen.ts`, `central-person-link-provenance.ts` or the upstream export | Verify the pinned commit's ancestry and refresh `central-person-link-provenance.unit.test.ts` and the §1 inventory |
| `approval-step-up-freshness.ts` or the OAuth callback | Compare UI copy and callback refusal evidence with the active freshness policy |
| Signing, key custody or a D130/D169 exception | Recheck the allowed algorithms, D1 guards and retirement scope in the dual-host reference |
| `createCheckGatePlan()` in `scripts/run-check-gate.ts` | The 12-gate list and count |
| `machine-token-policy.ts` constants | The constants listed in REVIEW.md and the table in `references/dual-host-and-auth.md` |
| `isStagingVerificationIssuer` or `isLoopbackListenHost` | The fail-closed staging rules |
| `pageContentSecurityPolicy` | The CSP checks |
| The token lists or scopes in `ui-architecture-gates.unit.test.ts` | The layer and R14 lists |
| The `@shadcn/lint` rules or scopes, or the React effect-ban override or its exception list, in `.oxlintrc.json` | `references/ui-portal-and-architecture.md` §4 (`@shadcn/lint`) and §4b (`UI-EFFECT-BAN`) |
| `packages/switchboard-ui/src/tokens/semantic-tones.ts` | `references/ui-portal-and-architecture.md` §4a (`UI-DS-TOKENS`, `UI-C1`) |
| `packages/sign-in-core/src/pages/island-lazy-markdown-chunks.unit.test.ts`, `packages/sign-in-core/tsdown.island.config.ts` or `packages/sign-in-test-support/src/page-performance.host.e2e.test.ts` | `references/ui-portal-and-architecture.md` §4b (`UI-BUNDLE-BUDGETS`, `UI-SUSPENSE-PRELOAD`) and §5b (`UI-APPROVALS-COLDLOAD`), and `../verify-auth/references/page-performance.md` |
| `packages/sign-in-host-cloudflare/src/worker-request-observability.ts`, `packages/sign-in-host-node/src/node-request-observability.ts`, `packages/sign-in-core/src/contracts/sign-in-tracing.ts` or `.github/workflows/nightly-page-performance.yml` | `REVIEW.md` host rows & CI summary, `references/dual-host-and-auth.md` §1/§4, and `../verify-auth/references/page-performance.md` |
| `scripts/verify-auth/ui-flow-storyboard.ts` or `packages/sign-in-test-support/src/ui-taste/**` | `references/ui-taste-review.md` and `../verify-auth/references/ui-taste-and-flow.md` |
| `/me?tab=signing-keys` UI or capture route (`scripts/verify-auth/ui-flow-storyboard.ts`, `packages/sign-in-test-support/src/ui-taste/**`, `../verify-auth/references/ui-taste-and-flow.md`) | Re-check the “Capture routes” note and advisory “Watch items” in [ui-taste-review.md](references/ui-taste-review.md) |
| `packages/sign-in-test-support/src/test-fixtures/page-performance-observation.ts` | The metric definitions and timing marks in `../verify-auth/references/page-performance.md`, and `references/ui-portal-and-architecture.md` §5b (`UI-APPROVALS-COLDLOAD`) |
| `packages/switchboard-auth-ui/src/ui-semantic-color-and-safety-gates.unit.test.ts` | `references/ui-portal-and-architecture.md` §4a (`UI-DS-TOKENS`, `UI-CONFIRM-TIERS`) |
| The `eval` script in `packages/composer-proxy/package.json`, `packages/composer-proxy/src/eval/run-eval.ts` or its intent set (`src/eval/golden-30-intents.ts`) | `references/ui-portal-and-architecture.md` §5a (`UI-CMDK-CONTRACT`) and the intent-eval proof in the REVIEW.md `packages/composer-proxy/**` row |
| The `verify-auth` journey table | The open-surface rules (Staging sign-in, Machine revocation (B3)) |
| `packages/composer-proxy/wrangler.example.jsonc` | Compare Worker placeholders, disabled preview settings, empty variables and required secret name with `references/dual-host-and-auth.md` §1 |
| `packages/app-host-cloudflare/src/{session-cookie,csrf-wall,return-to,oauth-routes,index,bff-proxy,worker-configuration}.ts`, `packages/sign-in-core/src/better-auth/auth-bff-{service,contracts}.ts`, or any `wrangler*.example.jsonc` | The split-origin hosted app checklist and Wrangler templates section in `references/dual-host-and-auth.md` |
| The routing of a package, or a new package under `packages/` | The REVIEW.md routing table |

## Not this skill's job

- Editing the candidate to make a check pass. Report the finding instead.
- Choosing which proof tiers a delivery needs overall (that belongs to the Lead and the governing spec); this skill audits that every applicable tier of the five-tier pyramid has observed proof or an explicit, justified N/A or named tool/platform gap.
- Accepting the delivery.

## Completion

Done when every changed path has been matched to a routing row and its reference checks, or explicitly listed as unchecked. Every finding has an anchor, a source and a consequence. Every conflict between sources is reported.
