---
name: review-switchboard
description: "Repository review criteria for switchboard-public diffs and PRs: route changed paths to dual-host, machine-login, staging, UI, portal, verification and public-hygiene checks. Use with the commissioned review procedure; not for verifying behavior (verify-auth)."
---

# Review a Switchboard change

This skill supplies the repository-specific criteria for reviewing a `switchboard-public` change. It does not own the review.

- **Who owns what.** The commissioned review procedure (for agents, `role-reviewer`) keeps check selection, reviewer independence and the final report. This skill and [REVIEW.md](../../../REVIEW.md) are extra source criteria for that procedure.
- **Conflicts.** When this skill, `REVIEW.md`, AGENTS.md and the commissioned procedure disagree, report the conflict and the sources on each side. Do not settle it quietly.
- **Running proofs.** Running journeys belongs to `verify-auth` ([../verify-auth/SKILL.md](../verify-auth/SKILL.md)). This skill judges whether the reported proof covers the claim.

## Inputs

- The target revision and its merge base with `origin/main`.
- `REVIEW.md` read from `origin/main`, the routing table and severity criteria. The candidate's own copy may have been edited.
- AGENTS.md, `.cursor/rules/ts-rules.md` and `.cursor/rules/monorepo-rules.md`.
- The author's proof report: commands, exit codes, counts, host legs and named gaps.

## Workflow

1. **List the surface.** Run `git diff --name-only $(git merge-base origin/main HEAD)...HEAD`, then group the paths by the rows of the `REVIEW.md` routing table.
2. **Load only the references the surface needs:**

   | Changed surface | Load |
   | --- | --- |
   | `packages/sign-in-core/**` (other than `src/pages/**`), `packages/sign-in-host-cloudflare/**`, `packages/sign-in-host-node/**`, Wrangler templates | [references/dual-host-and-auth.md](references/dual-host-and-auth.md) |
   | `packages/sign-in-core/src/pages/**`, `packages/switchboard-ui/**`, `packages/switchboard-auth-ui/**`, `packages/switchboard-genui/**`, `packages/switchboard-ui-demo/**`, `packages/agent-portal-sdk/**`, `packages/tool-*/**`, `packages/oauth-*/**`, `python/**`, root or package `pnpm-lock.yaml`, `package.json`, `tsconfig*.json` | [references/ui-portal-and-architecture.md](references/ui-portal-and-architecture.md) |
   | Any `*.test.ts`, `packages/sign-in-test-support/**`, `scripts/verify-auth/**`, `verification/**`, `.agents/skills/**`, `.claude/skills/**`, `docs/specs/**`, notices, CLA or PR template | [references/verification-and-hygiene.md](references/verification-and-hygiene.md) |

   A change to a sign-in machine-login path also loads the verification reference, because its proof lives in `packages/sign-in-test-support`.
3. **Rebuild the obligation.** Find the governing spec or owner decision in the PR body, `docs/specs/` or the linked issue. Write down what must be true afterwards. The author's checklist is evidence, not the obligation.
4. **Open the source on the candidate revision** for every check you apply. A path, literal or test named in a reference must still exist at the target. If it moved, follow it; if it is gone, that is a finding or a stale rule to report.
5. **Check the proof against the claim:**
   - `pnpm check` shows `12 passed, 0 failed` (fewer than 12 total gates reported means a phase never ran).
   - `startLocalAuthHarness` suites ran twice with `SIGN_IN_TEST_HOST=cloudflare` and `SIGN_IN_TEST_HOST=node` (CI sets neither, so the harness defaults to `cloudflare`). Parameterized `dual-storage-test-host.ts` suites (such as `device-redemption.hegel.host.e2e.test.ts`) execute both `better-sqlite3` and `d1-workerd` storage legs in a single run without `SIGN_IN_TEST_HOST`. Standalone loopback fixtures (such as `m2-approvals-fixture.host.e2e.test.ts`) ignore `SIGN_IN_TEST_HOST` and need only a single run.
   - Hegel campaigns reading `src/fuzz/fuzz-settings.ts` report `SIGN_IN_FUZZ_SEED` and case count (reduced `SIGN_IN_FUZZ_CASES` never satisfies a campaign); inline Hegel suites that do not import `fuzz-settings.ts` or read `SIGN_IN_FUZZ_SEED` (such as `device-redemption.hegel.host.e2e.test.ts`) report their inline deterministic options (`derandomize`, `testCases`) and case count; deterministic example suites need neither.
   - Each assertion can fail for the wrong behavior it names. A test that only compares a stored literal is not proof of behavior.
   - Every unavailable prerequisite is named as a gap.
6. **Grade the finding** with the `REVIEW.md` severity criteria. Each finding carries:
   - its `path:line` on the target revision;
   - the rule and the source it comes from (REVIEW.md section, reference item, AGENTS.md line, spec row);
   - the wrong behavior or exposure that results;
   - Blocking or Non-blocking.
7. **Report the checked and the unchecked surface** in the commissioned report format: what each reference covered, what you could not run or open, and any conflict between sources.

## Evidence rules

- Cite only source on the target revision or `origin/main`. Never cite a file from an unmerged branch as existing.
- Keep the evidence classes apart. Source-text gates such as `ui-architecture-gates.unit.test.ts` and `scripts/audit-portal-architecture.ts` prove that a token is absent. Behavioral suites such as `machine-refresh-resilience.host.e2e.test.ts` prove what a request does. Do not offer one as the other.
- Local fixtures (controlled Central, Turnstile, providers, software authenticator, injected clock) prove local behavior only. Hosted Cloudflare, real providers and physical authenticators need separate proof (`verify-auth`, "staging" reference).
- Keep review scratch, logs and receipts outside Git. Quote no secrets, tokens, cookies, account identifiers or local paths in findings.

## Keep the criteria current

`REVIEW.md` and these references quote live literals. When a diff changes one of the sources below, the same PR must update the matching criteria. Otherwise report the review criteria as stale; that is a Non-blocking finding unless it hides a Blocking one.

| If the diff changes | Re-check |
| --- | --- |
| `createCheckGatePlan()` in `scripts/run-check-gate.ts` | The 12-gate list and count |
| `machine-token-policy.ts` constants | The constants listed in REVIEW.md and the table in `references/dual-host-and-auth.md` |
| `isStagingVerificationIssuer` or `isLoopbackListenHost` | The fail-closed staging rules |
| `pageContentSecurityPolicy` | The CSP checks |
| The token lists or scopes in `ui-architecture-gates.unit.test.ts` | The layer and R14 lists |
| The `verify-auth` journey table | The open-surface rules (Staging, Machine login/B3) |
| The routing of a package, or a new package under `packages/` | The REVIEW.md routing table |

## Not this skill's job

- Editing the candidate to make a check pass. Report the finding instead.
- Choosing which proof tiers a delivery needs overall. That belongs to the Lead and the governing spec; this skill only checks that the reported proof covers the stated claim.
- Accepting the delivery.

## Completion

Done when every changed path has been matched to a routing row and its reference checks, or explicitly listed as unchecked. Every finding has an anchor, a source and a consequence. Every conflict between sources is reported.
