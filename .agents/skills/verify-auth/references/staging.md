# Staging sign-in

This journey stays open until BG staging exists. BG SO15 and SO16 own its acceptance.

See “Mandatory Staging Cutover & Real-Chromium Proof” in the Router's `RELEASE.md` for the cross-repo procedure. For staging and production cutovers, derive the required Worker secrets from each target environment's code, templates and actual private deployment configuration. Equal binding counts before and after deployment can hide a missing secret. When key custody changes, run each affected custody flow through successful completion. Reconcile what each participating `verify-*` skill declares unverified.

Before running SO15/SO16, repeatable Cloudflare deploys run through `pnpm exec tsx scripts/deploy-cloudflare-sign-in.ts --config <private-wrangler.jsonc> --env staging --smoke-origin <staging-origin>` (or standalone read-only smoke via `pnpm verify:sign-in:deployed --origin <staging-origin>`, see [deployed smoke](deployed-smoke.md)).

- **SO15** After each staging deploy, reset and seed test identities through the staging-only `testUtils` routes, then drive every signed-in journey against the deployed build.
- **SO16** Observe the four production refusals and one real Google or GitHub sign-in on staging per release. Use the dedicated test account, or have the owner sign in with a verifier observing.

Bind a screenshot of sign-in to the deployed build and observed session. Read the actual deployed response policy for CSP. To claim a deployed limiter, observe its refusal and unchanged state. Report local passkey observations separately from deployed proof. Machine revocation belongs to B3.

## Local staging owner-session entry

For changes to `POST /api/staging-verification/owner-session`, its issuer allowlist, Node Tailscale Serve ingress checks or production-secret refusals, run the permanent local fixture suites from the repository root after `pnpm install --frozen-lockfile && pnpm build`.

1. **Real Node TCP listener and trusted Tailscale Serve ingress** (direct HTTP loopback, synthetic Serve HTTPS tailnet headers on default and custom ports, raw duplicate/conflicting headers, unlisted loopback peer forwarding both external and self IP, and zero denied session effects).

```sh
pnpm exec vitest run --config vitest.config.ts --project integration \
  packages/sign-in-host-node/src/sign-in-node-host-staging-verification.integration.test.ts
```

2. **Dual-host real-entry E2E on both `workerd` (D1) and Node (SQLite)** (session issuance through organization creation, web-token mint and machine approval, unoffered `404` without secret, and non-text Worker binding).

```sh
SIGN_IN_TEST_HOST=cloudflare pnpm exec vitest run --config vitest.config.ts --project e2e-host \
  packages/sign-in-test-support/src/staging-verification-entry.host.e2e.test.ts
SIGN_IN_TEST_HOST=node pnpm exec vitest run --config vitest.config.ts --project e2e-host \
  packages/sign-in-test-support/src/staging-verification-entry.host.e2e.test.ts
```

3. **Configured-origin, effect-boundary and host-local production-refusal suites** (canonical origin lock, `xn--` punycode and production-domain refusals, direct per-request origin/`Host` guard before digest or storage work, Node CLI exit-2 and Worker fail-closed refusals on any supplied staging secret in production even with opt-in absent, and `wrangler.example.jsonc` template checks).

```sh
pnpm exec vitest run --config vitest.config.ts --project unit \
  packages/sign-in-core/src/contracts/staging-verification-configuration.unit.test.ts \
  packages/sign-in-core/src/better-auth/staging-verification-entry.unit.test.ts \
  packages/sign-in-host-cloudflare/src/worker-configuration.unit.test.ts \
  packages/sign-in-host-node/src/cli/load-sign-in-settings.unit.test.ts \
  scripts/deploy-cloudflare-sign-in.unit.test.ts
pnpm exec vitest run --config vitest.config.ts --project e2e-host \
  packages/sign-in-host-node/src/cli/sign-in-host-node.host.e2e.test.ts
```

These suites prove configured-origin validation (exact loopback, default-port `https://*.workers.dev` and two-label `https://<machine>.<tailnet>.ts.net` with optional custom port), per-request effect-boundary refusal before digest or storage work, unoffered `404` non-mounting, Node loopback/Serve ingress enforcement, and host-local production refusal when a staging secret is supplied on `getagentswitchboard.com`, `getagentswitchboard.dev` or their subdomains with the opt-in omitted.

Local evidence covers controlled Central, synthetic proxy headers and SQLite or Miniflare fixture state. Live staging acceptance stays open under SO15/SO16. It needs deployed-build proof for the applicable Tailscale Serve, Cloudflare and second-Mac paths, plus real sign-in, passkey and limiter observations.

See the public contracts for [sign-in core](../../../../packages/sign-in-core/README.md), [Node sign-in host](../../../../packages/sign-in-host-node/README.md), and [Cloudflare sign-in host](../../../../packages/sign-in-host-cloudflare/README.md).
