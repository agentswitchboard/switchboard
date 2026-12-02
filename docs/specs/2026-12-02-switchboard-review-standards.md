# Design Specification: `REVIEW.md` & `review-switchboard` Skill (`switchboard-public`)

- **Date:** 2026-12-02
- **Branch:** `feat/review-standards` (from `origin/main` @ `93fd6088f90c7e32db356ace96c56c69fedc9027`)
- **Governing Sources:**
  - `AGENTS.md`
  - `.cursor/rules/ts-rules.md`
  - `.cursor/rules/monorepo-rules.md`
  - `scripts/run-check-gate.ts`
  - `.agents/skills/verify-auth/SKILL.md`
  - `docs/specs/2026-12-02-machine-refresh-resilience.md`
- **Allowed Write Scope (Strict Non-Overlap):**
  - `REVIEW.md`
  - `.agents/skills/review-switchboard/SKILL.md`
  - `.agents/skills/review-switchboard/references/**`
  - `.claude/skills/review-switchboard` (relative symlink `../../.agents/skills/review-switchboard`)
  - `docs/specs/2026-12-02-switchboard-review-standards.md`
- **Forbidden Paths:** Zero edits to `packages/**`, `scripts/**`, `verification/**`, `.agents/skills/verify-auth/**`, `.github/**`, `package.json`, `pnpm-lock.yaml`, `AGENTS.md`, or any other worktree.

---

## 1. Architecture & Responsibility Split

1. **`REVIEW.md` (repo root, concise ~140–210 lines):**
   - Automatically discovered from the base branch (`origin/main`) by `role-reviewer` and human reviewers.
   - Maps every changed path surface (`packages/sign-in-core/**`, `packages/sign-in-host-cloudflare/**`, `packages/sign-in-host-node/**`, `packages/switchboard-ui/**`, `packages/switchboard-auth-ui/**`, `packages/agent-portal-sdk/**`, `packages/tool-*/**`, `packages/oauth-*/**`, `scripts/verify-auth/**`, `.agents/skills/**`, `python/**`) to its mandatory review lenses and proof gates.
   - Defines explicit **Blocking** vs **Non-blocking** severity criteria and links to `.agents/skills/review-switchboard/SKILL.md` for deep area checklists.
2. **`.agents/skills/review-switchboard/SKILL.md` + focused `references/`:**
   - Valid portable frontmatter (`name: review-switchboard`, concise trigger description, non-conflicting with `role-reviewer`'s authority — `role-reviewer` retains check selection, independence, and report ownership; any conflict is surfaced explicitly).
   - Concise workflow in `SKILL.md` (~70–120 lines) routing reviewers by changed surface to focused reference checklists:
     - `references/dual-host-and-auth.md`: Dual-host parity (`workerd + D1` vs `Node + SQLite`), machine-refresh resilience invariants, staging fail-closed issuer/Turnstile boundaries, and Wrangler public template hygiene.
     - `references/ui-portal-and-architecture.md`: Package ownership boundaries, `pnpm check` 12/12 gates, zero-SSR + CSP parity (`pageContentSecurityPolicy`), approvals/R14 isolation (`ui-architecture-gates.unit.test.ts`), no client-side mock fallbacks, strict TypeScript/Zod boundary rules, and Python SDK isolation.
     - `references/verification-and-hygiene.md`: 5-tier verification pyramid audit, Hegel swarm rule-starvation & behavioral mutation sensitivity checks, `verify-auth` upkeep rules (preserving open unverified surfaces such as B3 revocation), and public-repo privacy/CLA/symlink hygiene.
3. **`.claude/skills/review-switchboard`:**
   - Relative symlink `../../.agents/skills/review-switchboard` matching `.claude/skills/verify-auth` and resolving strictly inside the repository.

---

## 2. Ground-Truth Anchor Contract (Must Match `origin/main` @ `93fd6088`)

Every pre-existing file path, package name, script name, and contract literal cited in `REVIEW.md` and `.agents/skills/review-switchboard/**` MUST genuinely exist on `origin/main` (`93fd6088f90c7e32db356ace96c56c69fedc9027`), and every head self-reference (`REVIEW.md`, `.agents/skills/review-switchboard/**`, `.claude/skills/review-switchboard`) MUST resolve at `HEAD` — never cite unmerged branch files as already present:

- **Dual-host & runtime boundaries:**
  - `packages/sign-in-core/src/better-auth/authorization-fenced-adapter.ts` (interactive transactions disabled on D1; use `platform.runAtomically`)
  - `packages/sign-in-host-cloudflare/src/sign-in-database.ts` (`withSession('first-primary')`)
  - `packages/sign-in-host-node/src/sign-in-http-listener.ts` (`headersDistinct` repeated `Content-Type` refusal `415`, `Upgrade` precedence `403`, loopback-only staging ingress)
  - `packages/sign-in-host-node/src/sign-in-node-host.ts` (Node host startup guards and loopback staging bind checks)
  - `packages/sign-in-host-cloudflare/wrangler.example.jsonc` and `packages/tool-host-cloudflare/wrangler.example.jsonc` (public templates with synthetic placeholder IDs only)
  - `scripts/audit-portal-architecture.ts` (enforces clock/UUID injection — zero ambient `Date.now()` / `new Date()` in sign-in core, tests, and `scripts/verify-auth/`)
- **Auth, machine-login & fail-closed staging boundaries:**
  - `packages/sign-in-core/src/machine-login/machine-token-policy.ts` (`5s` forward skew, `60s` redemption window, `3600s` machine access TTL, `2_592_000s` refresh TTL, `300s` replay window, `5s` `Retry-After`)
  - `packages/sign-in-core/src/better-auth/machine-refresh-rotation.ts` and `packages/sign-in-core/src/storage/machine-refresh-store.ts` (pre-commit signing/validation, single atomic `platform.runAtomically` retire+replay+conditional `INSERT ... SELECT`, concurrent convergence, `300s` replay with live Central check, atomic family wipe on reuse)
  - `packages/sign-in-core/src/better-auth/sign-in-http-handler.ts` (pre-classification machine candidate guard so DB faults emit `503 temporarily_unavailable` + `Retry-After: 5` + `Cache-Control: no-store`, never `503 sign-in-unavailable` or `400 invalid_grant`)
  - `packages/sign-in-core/src/response-release/machine-device-response.ts` (flat public `400 {"error":"invalid_grant"}` on V5c refusal without leaking internal Central reasons; `5xx` normalized to `503 temporarily_unavailable`)
  - `packages/sign-in-core/src/contracts/deployment-configuration.ts` and `packages/sign-in-core/src/staging-verification/staging-verification-request.ts` (`isStagingVerificationIssuer`: currently exact loopback on any port, or 1-/2-label HTTPS `*.workers.dev` on the default port; never widen `isStagingVerificationIssuer` or admit any staging-only option such as Turnstile-off or `*.ts.net` on custom/production domains without explicit owner approval)
- **UI, portal & architecture boundaries:**
  - `packages/sign-in-core/src/pages/page-document.tsx` (`pageContentSecurityPolicy` — strict nonce CSP, `https://challenges.cloudflare.com` only on `challenge === 'turnstile'`, exact `centralWebSocketOrigin`, zero-SSR static HTML shell)
  - `packages/switchboard-auth-ui/src/ui-architecture-gates.unit.test.ts` (forged `data-sb-frame`/`data-sb-view` guard, approvals/R14 isolation keeping M2 approvals routes/components/flags out of `sign-in-core`)
  - `scripts/run-check-gate.ts` (all 12 gates: `build`, `cli-architecture`, `package-versions`, `zod-version`, `test-taxonomy`, `portal-architecture`, `portal-exports`, `portal-contracts`, `lint`, `format`, `type-aware-lint`, `typecheck`)
  - `packages/switchboard-ui`, `packages/switchboard-auth-ui`, `packages/agent-portal-sdk`, `python/agent-vm-agent-portal-sdk`
- **Verification pyramid & public-repo hygiene:**
  - `packages/sign-in-test-support/src/fuzz/fuzz-settings.ts`, `packages/sign-in-test-support/src/device-redemption.hegel.host.e2e.test.ts`, `packages/sign-in-test-support/src/fuzz/organization-sequences.host.e2e.test.ts`, `packages/sign-in-test-support/src/machine-refresh-resilience.host.e2e.test.ts`
  - `scripts/verify-auth/*.ts` and `.agents/skills/verify-auth/SKILL.md` (with `.claude/skills/verify-auth -> ../../.agents/skills/verify-auth`)
  - `.github/PULL_REQUEST_TEMPLATE.md`, `CLA.md`, `CONTRIBUTING.md`, `THIRD_PARTY_NOTICES.md`

---

## 3. Verification Criteria

1. Every cited pre-existing file path, package name, script name, and contract literal matches `origin/main` (`93fd6088`) verbatim, and every head self-reference (`REVIEW.md`, `.agents/skills/review-switchboard/**`, `.claude/skills/review-switchboard`) resolves at `HEAD`.
2. `.claude/skills/review-switchboard` is a relative symlink `../../.agents/skills/review-switchboard` resolving strictly inside the repo.
3. `pnpm install --frozen-lockfile && pnpm check` passes `12/12` (exit `0`).
4. Public-redaction grep across the full diff returns zero actionable disclosures (no local paths, secrets, live `op://` vault refs, Cloudflare account UUIDs, production D1 names, or private machine IDs), with any generic policy-wording hits explicitly classified.
5. Dry-run effectiveness proof against at least 2 real historical commits (`1162c9d` PR #37 and `93fd608` PR #38) demonstrating the rules route every changed path cleanly to real invariants without false-positive noise or unsatisfiable proof demands.
