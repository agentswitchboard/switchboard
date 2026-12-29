# Person CLI device login

Expected result: [sign-in core](../../../../packages/sign-in-core/README.md) and [owner CLI fleet commands](../../../../packages/sign-in-owner-cli/README.md#fleet-commands) define the person-fleet issuance and CLI device authorization contract:

- **RFC 8628 start and response shape:** `POST /api/auth/device/code` accepts only the closed 4-key form (`client_id`, `scope`, `resource`, `organization_id`) for the configured person fleet CLI client and returns the exact 5-key payload (`device_code`, `user_code`, `verification_uri`, `expires_in`, `interval`). `verification_uri_complete` is never emitted.
- **Manual `/device` entry and same-origin APIs:** `GET /device` renders manual code entry without reading `personCliDeviceCode` on query parameters (`GET /device?user_code=` performs zero lookup reads). Same-origin `POST /api/auth/cli-device/lookup`, `POST /api/auth/cli-device/approve`, and `POST /api/auth/cli-device/deny` enforce live session, organization membership, and Origin checks.
- **Recent second-factor step-up and fail-closed `never-enrolled` refusal:** Approving requires a second factor confirmed within 15 minutes (`decideRecentSecondFactor`). Accounts with no enrolled second factor fail closed with `403 secondFactorNotEnrolled`, disable the Approve action with a link to `/me`, and still allow Deny.
- **Pre-redeem DPoP confirmation, live organization binding, and single-use atomic redemption:** Polling `POST /api/auth/oauth2/token` (`urn:ietf:params:oauth:grant-type:device_code`) verifies the ES256 DPoP proof before redeeming, enforces live organization membership and authorization fences, and atomically transitions `approved -> redeemed` once so concurrent polls release at most one token pair.
- **EdDSA `person-fleet` issuance, refresh rotation, and `/ws/cli-token` mint.** The initial and refreshed access tokens carry the same owner claims as loopback sign-in, including `organization:repairWork`. Each token has its own ID and binds to the requesting CLI key. The refreshed access token and its proof authorize a single-use `/ws/cli-token` credential for the approved organization.
- **Cross-table `userCode` uniqueness triggers:** Bidirectional SQLite and D1 triggers prevent colliding active `userCode` values across `personCliDeviceCode` and `deviceCode`.

Prerequisites and entry: run from the repository root with Node 24.7.0 and the pnpm version in `package.json`, after `pnpm install --frozen-lockfile`, `pnpm build`, and installing the pinned Playwright Chromium bundle. Run:

```sh
pnpm exec tsx scripts/verify-auth/person-cli-device-login.ts
```

Use `--host <both|cloudflare|node>` to select the E2E host leg (default `both`), or `--help` to print options and exit 0.

The driver runs these suites sequentially against local hosts:

1. Unit and Hegel property rules: `packages/sign-in-core/src/cli-device-login/person-cli-device-contracts.unit.test.ts`, `packages/sign-in-core/src/cli-device-login/person-cli-device-rules.unit.test.ts`, and `packages/sign-in-core/src/cli-device-login/person-cli-device-rules.hegel.unit.test.ts`.
2. Real Chromium card component proofs: `packages/switchboard-auth-ui/src/approvals/cli-device-login-card.browser.unit.test.ts`.
3. Dual-leg storage redemption barrier and schema trigger proofs (`better-sqlite3` and `d1-workerd`): `packages/sign-in-test-support/src/person-cli-device-redemption.host.e2e.test.ts` and `packages/sign-in-test-support/src/sign-in-migration-schema.host.e2e.test.ts`.
4. Full browser and HTTP E2E on `cloudflare` (workerd + D1) and `node` (Node + SQLite): `packages/sign-in-test-support/src/person-cli-device-login.host.e2e.test.ts`.

Failures that matter: emitting `verification_uri_complete` or accepting unexpected form keys on `/api/auth/device/code`; reading `personCliDeviceCode` from `GET /device?user_code=`; allowing approval without a second factor confirmed within 15 minutes or enabling approval for a never-enrolled user; redeeming before verifying the ES256 DPoP proof; releasing two token pairs under concurrent polls; issuing a token for a changed or non-member organization; or accepting duplicate `userCode` rows across `personCliDeviceCode` and `deviceCode`.

Gotchas and unverified surfaces: local harnesses use controlled social identity, Turnstile, TOTP authenticators, and Central fixtures on local Node/SQLite and workerd/D1 instances. They do not establish live hosted Cloudflare/staging deployment settings, real identity providers, physical authenticators, or live mixed-version `codex-router central login` client interoperability, which remain separate staging proof.

Public contracts: [sign-in core](../../../../packages/sign-in-core/README.md) and [owner CLI fleet commands](../../../../packages/sign-in-owner-cli/README.md#fleet-commands).
