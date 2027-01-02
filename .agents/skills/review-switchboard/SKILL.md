---
name: review-switchboard
description: "Repository review criteria for switchboard-public diffs and PRs: route changed paths to dual-host, machine-login, staging, UI, portal, verification and public-hygiene checks. Use with the commissioned review procedure; not for verifying behavior (verify-auth)."
---

# Review a Switchboard change

Load `AGENTS.md`, [REVIEW.md](../../../REVIEW.md), this skill, and the matching references that `REVIEW.md` routes to, at the policy revision defined in [Where the rules are read from](../../../REVIEW.md#where-the-rules-are-read-from) (`git show <policy-revision>:<path>`). Never load rules through candidate worktree links.

- **Who owns what.** The commissioned review procedure (`role-reviewer` / `practices-review`) owns check selection, independence, and the report. Running live journeys belongs to [verify-auth](../verify-auth/SKILL.md). Report any conflict between sources instead of settling it quietly.
- **Proposed rubric edits.** Review changes to `AGENTS.md`, `REVIEW.md`, or `.agents/skills/review-switchboard/**` against the policy revision's rubric and `AGENTS.md`.

## Workflow

1. **List touched paths.** Run `git diff --no-renames --name-only <policy-revision>..<target>` and match every path to all matching rows in [REVIEW.md](../../../REVIEW.md#routing) (including the catch-all row so zero paths go unchecked).
2. **Load only the matching references at `<policy-revision>`:**
   - **Portable cores, sign-in, dual hosts, app Worker, owner CLI, Wrangler templates, D130/D169:** [references/dual-host-and-auth.md](references/dual-host-and-auth.md)
   - **Web UI, design system, composer proxy, portal SDK, tool portal, OAuth broker, config contracts:** [references/ui-portal-and-architecture.md](references/ui-portal-and-architecture.md)
   - **Any change that can alter rendered UI:** [references/ui-taste-review.md](references/ui-taste-review.md)
   - **Verification, test support, scripts, skills, CI, manifests, docs, fallback, or any behavioral change:** [references/verification-and-hygiene.md](references/verification-and-hygiene.md)
3. **Rebuild the obligation.** Open the governing spec, ADR, or owner decision; inspect `<target>` source directly rather than trusting summaries.
4. **Check proof and hygiene.** Confirm required `check` CI gate is green on `<target>`, affected `SIGN_IN_TEST_HOST=node` runs outside CI's focused Node subset and affected [VERIFICATION.md](../../../VERIFICATION.md#which-features-to-check) feature checks ran honestly, deciding full-resolution UI frames exist for rendered changes, tests can fail for the wrong behavior (`D192`), and diff, commit messages, PR body, and screenshots pass public-repo hygiene.
5. **Grade findings.** Every finding cites repo-relative `path:line` on `<target>`, rule/source, wrong behavior or exposure, and `Blocking` vs `Non-blocking` per [REVIEW.md](../../../REVIEW.md#severity). Report checked and unchecked surfaces honestly.

## Evidence boundaries

- Required `check` CI gate runs `pnpm check` (12 gates), unit, integration, browser component tests, 4-shard Cloudflare `e2e-host`, and focused Node parity — do not ask for duplicate hand receipts for `pnpm check` once `check` is green.
- Keep static/AST checks (`ui-architecture-gates.unit.test.ts`, `audit-portal-architecture.ts`) apart from runtime behavioral tests.
- Local fixtures (controlled Central, Turnstile, providers, software passkeys, injected clock) prove local behavior only, never hosted Cloudflare, physical iOS Safari, or live providers.
- Keep review scratch, logs, and screenshots outside Git and redact private identifiers from public text.

## Keep the criteria current

When a diff changes one of the sources below, check whether the matching review reference needs an update in the same PR (or report stale criteria as `Non-blocking` unless it hides a `Blocking` defect):

| If the diff changes | Re-check |
| --- | --- |
| `packages/sign-in-core/src/{central-link,person-link}/generated/*.gen.ts` or provenance tests | [dual-host-and-auth.md §1](references/dual-host-and-auth.md#1-dual-host-parity-workerd--d1-vs-node--sqlite) |
| `isStagingVerificationIssuer`, `isLoopbackListenHost`, or `packages/app-host-cloudflare/**` | [dual-host-and-auth.md §3–§4](references/dual-host-and-auth.md#3-fail-closed-staging-options) |
| Signing, key custody, D1 guards, or a `D130`/`D169` exception | [dual-host-and-auth.md §5](references/dual-host-and-auth.md#5-post-quantum-cryptography-d1-writes-and-key-lifecycle) |
| `pageContentSecurityPolicy`, `ui-architecture-gates.unit.test.ts`, `.oxlintrc.json` UI/effect rules, or `semantic-tones.ts` | [ui-portal-and-architecture.md §3–§4b](references/ui-portal-and-architecture.md#3-zero-ssr-pages-and-csp-parity) |
| `approval-step-up-freshness.ts`, `packages/composer-proxy/**`, or `page-performance.host.e2e.test.ts` | [ui-portal-and-architecture.md §5–§5b](references/ui-portal-and-architecture.md#5-no-mock-data-standing-in-for-an-api-error--outbound-compose-privacy) |
| `scripts/verify-auth/ui-flow-storyboard.ts` or `packages/sign-in-test-support/src/ui-taste/**` | [ui-taste-review.md](references/ui-taste-review.md) |
| `VERIFICATION.md`, `.agents/skills/verify-auth/references/journeys.md`, `.github/workflows/ci.yml`, or new `packages/*` | [REVIEW.md#routing](../../../REVIEW.md#routing) and [verification-and-hygiene.md](references/verification-and-hygiene.md) |

## Not this skill's job

- Editing candidate product code, driving live journeys (`verify-auth`), or accepting/merging the PR.
