# Split-origin hosted app, IdP OAuth2 & D167 hygiene (V8, V9, V10, V12)

Verification for the hosted three-origin split (`auth.` pure IdP and stateless `app.` BFF in `packages/app-host-cloudflare`), first-party confidential web OAuth2+PKCE with `max_age`/`acr_values` and `fresh=1` / `min_auth_time` passkey-only step-up and HMAC `end_session_proof` sign-out (`V8`), real-Chromium loopback HTTPS sibling-origin cookies, CSRF, live compose revocation, and step-up identity retention (`V9`), split-origin `auth.` `303` redirects with single-origin `switchboard-pair` parity and Layer 3A href purity (`V10`), and `D167` clean-start D1 indexes, single-session reuse, and TanStack Query `staleTime` separation (`V12`). Rust Central multi-origin `/ws/web` admission and CLI approval URL output (`V11`) live in `agentswitchboard/agent-collaboration` and have separate verification there.

## Prerequisites

- Node 24.7.0, the pnpm version in `package.json`, `pnpm install --frozen-lockfile`, `pnpm build` (builds `sign-in-core`, `sign-in-host-cloudflare`, `app-host-cloudflare`, and embedded page assets), and Playwright's pinned Chromium bundle.
- In isolated environments with an overridden `HOME`, point `PLAYWRIGHT_BROWSERS_PATH` at the machine's Playwright browser cache (for example, `~/Library/Caches/ms-playwright` on macOS) and set `WRANGLER_LOG_PATH=/tmp/wrangler-logs` so Wrangler writes debug logs to a writable directory.
- Local runs need no external network, live OAuth credentials, secrets, or `openssl` binary.

### Loopback HTTPS and Miniflare 5 harness mechanics

`packages/sign-in-test-support/src/test-fixtures/split-origin-app-runtime.ts` runs production `sign-in-host-cloudflare` and `app-host-cloudflare` Worker bundles in one Miniflare 5 runtime behind a loopback `node:https` server with a pure-Node ephemeral EC P-256 self-signed X.509 certificate (`split-origin-certificate.ts`, SANs `auth.switchboard.test`, `app.switchboard.test`, `central.switchboard.test`, and `127.0.0.1`):

1. **Miniflare 5 non-loopback `Origin` preservation (`T1`):** Calling `miniflare.getWorker('app-worker').fetch()` with a non-loopback `Origin` header (`https://app.switchboard.test:<port>` or `https://auth.switchboard.test:<port>`) fails at Miniflare's proxy with `403 Invalid Origin header` before the Worker executes. The runtime places a small `split-origin-router` entry Worker first in `workers` (routing by hostname to `APP` and `AUTH` Service Bindings and restoring `host = url.host`), forwards `sec-fetch-mode` through `MF-Sec-Fetch-Mode` so `dispatchFetch` preserves navigation headers, and dispatches via `miniflare.dispatchFetch(url, ...)`. Inside workerd, `app-worker` calls `auth-worker` over three separate Service Bindings (`AUTH_HTTP` default entrypoint, `AUTH_BFF` named `AuthBff` WorkerEntrypoint, and `AUTH_JWKS` named `SignInJwks` WorkerEntrypoint).
2. **Strict deployed Turnstile and `wss://` Central (`T2`):** `signInConfigurationSchema` requires `turnstile: { kind: 'deployed' }` and a `wss://` `centralWebSocketOrigin` for non-loopback `.test` origins. The runtime keeps production configuration strict, stubs Turnstile siteverify on outbound fetch, and relays `wss://central.switchboard.test:<port>` over the same loopback TLS server to `stand-in-central-approvals.ts`.
3. **Chromium SPKI pinning (`V9`):** Chromium launches with `--host-resolver-rules="MAP auth.switchboard.test 127.0.0.1, MAP app.switchboard.test 127.0.0.1, MAP central.switchboard.test 127.0.0.1"` and `--ignore-certificate-errors-spki-list=<spkiSha256>` with `ignoreHTTPSErrors: false`. That pins TLS trust to the ephemeral test certificate and runs native `__Host-` cookie enforcement, `Sec-Fetch-Site: same-site`, `wss://`, and CDP `WebAuthn.addVirtualAuthenticator` on `rpId = auth.switchboard.test`.
4. **Controlled-clock `max_age`/`acr_values`/`min_auth_time` (`fresh=1` passkey-only step-up) and indexed D1 (`T3`, `T4`):** `sign-in-core` checks `max_age`, `acr_values`, and `min_auth_time` (`fresh=1` passkey-only step-up) against `session.secondFactorAt` and `session.secondFactorMethod` using `platform.clock.now()` before delegating to `@better-auth/oauth-provider` (which otherwise checks `session.createdAt` against wall-clock `new Date()`). Clean-start SQLite migrations include composite, partial, and unique expression indexes so every hot `D167` query plans with `SEARCH ... USING [COVERING] INDEX` and zero `SCAN`, with zero `USE TEMP B-TREE` on all index-ordered hot queries and one explicit `USE TEMP B-TREE FOR ORDER BY` exception for `listOrganizationPeople`'s per-organization sort.

## Entry points

Run from the repository root after `pnpm build`.

### 1. First-party web OAuth2+PKCE, step-up & `end_session_proof` (`V8`)

```sh
pnpm exec vitest run --config vitest.config.ts --project integration \
  packages/sign-in-test-support/src/core-tests/first-party-web-oauth.integration.test.ts
pnpm exec vitest run --config vitest.config.ts --project e2e-host \
  packages/sign-in-test-support/src/split-origin-app-host.host.e2e.test.ts \
  -t "starts production auth/app workerd bindings"
```

### 2. Hosted `app-host-cloudflare` unit suite & real-Chromium HTTPS sibling-origin E2E (`V9`)

```sh
pnpm exec vitest run --config vitest.config.ts --project unit \
  packages/app-host-cloudflare/src/session-cookie.unit.test.ts \
  packages/app-host-cloudflare/src/csrf-wall.unit.test.ts \
  packages/app-host-cloudflare/src/app-request-handler.unit.test.ts
pnpm exec vitest run --config vitest.config.ts --project e2e-host \
  packages/sign-in-test-support/src/split-origin-app-host.host.e2e.test.ts
```

Running `split-origin-app-host.host.e2e.test.ts` without `-t` executes both the non-Chromium workerd `V8` proof and the full HTTPS Chromium `V9` journey.

### 3. Split-origin `auth.` `303` redirects, `switchboard-pair` parity & Layer 3A href purity (`V10`)

```sh
pnpm exec vitest run --config vitest.config.ts --project integration \
  packages/sign-in-test-support/src/core-tests/split-origin-routing.integration.test.ts \
  packages/sign-in-host-node/src/pair/switchboard-pair.integration.test.ts
pnpm exec vitest run --config vitest.config.ts --project unit \
  packages/sign-in-host-node/src/pair/pair-files.unit.test.ts \
  packages/sign-in-host-node/src/pair/pair-health.unit.test.ts \
  packages/sign-in-host-node/src/pair/pair-lifecycle.unit.test.ts \
  packages/sign-in-host-node/src/pair/pair-serve.unit.test.ts \
  packages/sign-in-host-node/src/pair/pair-settings.unit.test.ts \
  packages/sign-in-host-node/src/pair/pair.hegel.unit.test.ts \
  packages/switchboard-auth-ui/src/ui-architecture-gates.unit.test.ts
```

### 4. `D167` SQLite `EXPLAIN QUERY PLAN`, single D1 session & Query `staleTime` (`V12`)

```sh
pnpm exec vitest run --config vitest.config.ts --project integration \
  packages/sign-in-test-support/src/core-tests/d167-query-plan.integration.test.ts
pnpm exec vitest run --config vitest.config.ts --project unit \
  packages/sign-in-host-cloudflare/src/worker-configuration.unit.test.ts \
  packages/sign-in-core/src/pages/islands/person-link-query-factories.unit.test.ts
```

## Required observations

Report the tested commit SHA, exact commands, exit codes, pass/fail/skip counts, post-close process check (`NO_LINGERING_PROCESSES` for `workerd` and Chromium processes from the run), and every observation below:

- **`V8` (Node integration + workerd host):**
  - Confidential first-party client (`app-web`) completes `client_secret_basic` + `S256` PKCE redemption and receives a `<=300s` `ML-DSA-65` AKP `at+jwt` web-session token bound to `iss = authOrigin`, `aud = appOrigin`, `sub`, `sid`, `second_factor_at`, and `second_factor_method` with no `refresh_token`.
  - Stale `secondFactorAt > max_age` or TOTP-only confirmation under `acr_values=urn:switchboard:2fa:passkey` redirects to `/owner-ready?authorize=...` instead of minting, while `urn:switchboard:2fa:any` accepts TOTP and records `second_factor_method: "totp"`. Redemption rechecks the bound factor requirement if the session changes before token exchange.
  - `min_auth_time` is enforced on authorize, persisted on the authorization code, and rechecked at token redemption and release (rejecting confirmations earlier than `min_auth_time`, and enforcing the `fresh=1` fixed `60s` passkey-only window).
  - Missing or wrong `client_secret_basic`, unregistered `redirect_uri`, non-`S256` PKCE, foreign `resource`, code replay, and cross-audience verification (`admin.`) all fail closed (`400`/`401`).
  - `AuthBff.revokeSession` revokes the D1 session first and mints an HMAC-SHA256 `end_session_proof` (`alg: HS256`, `typ: switchboard-end-session+jwt`, `iss = aud = authOrigin`, `exp - iat <= 60`). Valid proof with the revoked or absent `auth.` cookie returns `303` to the allowlisted `post_logout_redirect_uri` with `Max-Age=0`. Mismatched live `sid`, tampered cookie, asymmetric `ML-DSA-65` / `EdDSA` JWT presented as `end_session_proof`, and foreign `post_logout_redirect_uri` return `403` without clearing or revoking another live session.
- **`V9` (app-host unit + real-Chromium HTTPS sibling origins):**
  - Virtual WebAuthn passkey registration succeeds on `https://auth.switchboard.test:<port>/me` (`rpId = auth.switchboard.test`).
  - Browser OAuth2+PKCE callback sets `__Host-sb_app_session` (`domain: "app.switchboard.test"`, `path: "/"`, `httpOnly: true`, `secure: true`, `sameSite: "Lax"`, zero `Domain=`, invisible to `document.cookie`, absent on `auth.switchboard.test`, AEAD envelope `v1.<keyId>.<iv>.<ct>`). Dual-key `APP_SESSION_KEYS` rotation accepts the prior key on reads and re-seals under the new primary key (`v1.new.*`) on fresh login.
  - Navigating `/approvals` -> `/organization-admin` -> `/people` -> `/approvals` preserves `window` identity, keeps `central.passages.length === 1`, emits `0` `securitypolicyviolation` events and `0` Central wire violations, and completes `POST /api/ui/compose` (`200`, `composeCalls === 1`).
  - Open-redirect `returnTo` values (`//evil.test`, `https://evil.test`, `/\evil.test`) on `/auth/login`, `/auth/step-up`, and `/auth/callback` return `400`.
  - Sibling-origin `POST`s from `https://auth.switchboard.test:<port>` to `/ws/web-token`, `/api/ui/compose`, `/api/auth/organization/invite-member`, and `/auth/sign-out` arrive at `app-worker` with `origin === authOrigin`, `sec-fetch-site === "same-site"`, and `cookiePresent === true`, and `app-host-cloudflare` refuses all four with `403` without incrementing `composeCalls`.
  - Cross-origin step-up (`secondFactorRequired` on workspace create) redirects top-level to `auth./owner-ready`, completes real virtual-authenticator passkey confirmation, returns to `app./organization-admin` with zero automatic replay (`createOrganizationWorkspace` count stays `1`, 5m `sessionStorage` key cleared on read), and explicit user retry reuses the exact retained `operationId`.
  - Fresh signing-key step-up (`confirmFreshSigningKeyStepUp`): legacy `GET /auth/step-up?acr_values=urn:switchboard:2fa:passkey&fresh=1&returnTo=/organization-admin?tab=signing-keys` redirects to `auth./owner-ready` passkey-only UI with zero TOTP/recovery switches, completes virtual passkey confirmation, passes `/auth/callback` verifying `minAuthTime`, and redirects `303` to `auth./me?tab=signing-keys` with the `Organization keys` tab selected (`list` succeeds and `Create first key` renders). On a fresh document, non-owner `auth./me?tab=signing-keys` strips to `auth./me` (`0` `/ws/web-token` mints, `0` Central WebSockets) and owner `auth./me` Personal also emits `0` mints and `0` sockets; clicking `Organization keys` connects lazily (`1` mint, `1` socket) and clicking `Create first key` completes 1-tap in-place WebAuthn passkey confirmation (`navigator.credentials.get` count `1`, `/api/auth/passkey/confirm` `200`, same `window`, `0` `/auth/step-up` redirects, `0` document reloads) and stages a key (`Setup in progress · Step 2 of 3`).
  - Account Security navigates top-level to `auth./me`, `/device` navigates to `auth./device`, live D1 role demotion immediately returns `403` on `/api/fleet/signed-in-route-context?route=%2Fpeople` and `/api/auth/organization/invite-member`, and live D1 session revocation immediately returns `401` on route-context, `/ws/web-token`, and `/api/ui/compose` (`composeCalls` stays `1`).
- **`V10` (split-origin redirects + pair parity + Layer 3A href gate):**
  - Split-origin `auth.` returns `303 See Other` with `cache-control: no-store` to exact `appOrigin + path` with arbitrary query parameters stripped across `/`, `/approvals`, `/approvals/<canonical-uuidv7>`, `/organization-admin`, `/people`, `/machines`, and contributed `spa-route`s; malformed `/approvals/BAD`, `/approvals//evil.invalid`, and uppercase UUIDv7 return `404` with no `location` header.
  - Connector OAuth callback landings redirect to `${appOrigin}/approvals?connector=connected|pending`.
  - Single-origin mode (`appOrigin` unset or equal to `issuer`) and all `packages/sign-in-host-node/src/pair/*.test.ts` suites pass with zero OAuth2 redirect hop, and `packages/switchboard-auth-ui/src/ui-architecture-gates.unit.test.ts` rejects any non-overridable hardcoded relative `href`/`action`.
- **`V12` (`D167` SQLite query plans + single D1 session + Query `staleTime`):**
  - `d167-query-plan.integration.test.ts` captures real Drizzle SQL on the clean-start migration schema across the hot store queries (`listPendingDeviceCodesForApprover` with `LIMIT 50` on 51 seeded pending rows, `readPending` across all three `PendingRevisionQuery` modes — global `due`, org-scoped `due`, and org-scoped `all-unacknowledged-for-organization` — `listOrganizationPeople`, `readMemberRole`, `readActiveOrganizationMemberByEmail`, `readyOrganizationIds`, `readPersonSession`, `readPersonSessionWithStatus`, `isPersonOrganizationSessionActive`, `readPersonFleetSnapshot`, `readSynchronization`, `providerEmailAllowed`, `deleteSession`, and the `lower(email)` expression-index check). `expectEfficientPlans` refuses `/\bSCAN\b/u` across all plan lines of every captured query and refuses `USE TEMP B-TREE` by default across all index-ordered hot queries, explicitly permitting `USE TEMP B-TREE FOR ORDER BY` only via `{ allowTemporaryOrderBy: true }` for `listOrganizationPeople` (where per-organization member and invitation listing sorts after indexed organization lookup). The suite also runs a real-SQLite dropped-index falsifier (`DROP INDEX deviceCode_approver_pending_idx`) and a dedicated negative meta-test proving joined-table `SCAN`, unallowed `USE TEMP B-TREE FOR ORDER BY`, and `USE TEMP B-TREE FOR DISTINCT` all throw.
  - `worker-configuration.unit.test.ts` proves `binding.withSession()` runs once per request (reused across `openDatabase()` calls in the same request, fresh on the next request) and immutable parsed configuration is frozen and cached per isolate.
  - `person-link-query-factories.unit.test.ts` proves Central read queries reuse cache within `staleTime: 15_000` / `gcTime: 300_000` (1 call for 2 fetches) while `signInQueryOptions` route-context admission keeps `staleTime: 0` (2 calls for 2 fetches).

## Mutation sensitivity probes (isolated APFS copy)

When verifying guard sensitivity on a candidate commit, clone an isolated APFS copy (leaving the candidate worktree untouched), confirm baseline green, apply each single-line mutant in turn, confirm the named test fails red, and restore clean state:

| Probe | Check | Mutant in isolated copy | Expected red test |
| --- | --- | --- | --- |
| `M-V8a` | `V8` | Relax `alg: 'HS256'` / `typ` pin in `packages/sign-in-core/src/better-auth/end-session-proof.ts` or skip incoming `sid` match on end-session | `first-party-web-oauth.integration.test.ts` & `split-origin-app-host.host.e2e.test.ts` (asymmetric algorithm confusion / mismatched `sid`) |
| `M-V8b` | `V8` | Allow `totp` / `app` to satisfy `urn:switchboard:2fa:passkey` in `sign-in-core` step-up check | `first-party-web-oauth.integration.test.ts` & `split-origin-app-host.host.e2e.test.ts` |
| `M-V9a` | `V9` | Accept `sec-fetch-site === 'same-site'` in `packages/app-host-cloudflare/src/csrf-wall.ts` or skip `AUTH_BFF.verifySession` on `/api/ui/compose` in `bff-proxy.ts` | `csrf-wall.unit.test.ts` & `split-origin-app-host.host.e2e.test.ts` (sibling `POST` `403` / revoked compose `401`) |
| `M-V9b` | `V9` | Append `; Domain=.switchboard.test` to `__Host-sb_app_session` in `packages/app-host-cloudflare/src/session-cookie.ts` | `session-cookie.unit.test.ts` & `split-origin-app-host.host.e2e.test.ts` (Chromium rejects `__Host-` with `Domain=`) |
| `M-V9c` | `V9` | Neutralize the `fresh=1` admission guard or the `/auth/callback` `minAuthTime` guard in `packages/app-host-cloudflare/src/oauth-routes.ts` | `app-request-handler.unit.test.ts` |
| `M-V10a` | `V10` | Preserve `url.search` on split-origin `auth.` `303` redirect or bypass canonical UUIDv7 check on `/approvals/<seg>` in `sign-in-http-handler.ts` | `split-origin-routing.integration.test.ts` |
| `M-V10b` | `V10` | Plant `<a href="/device">Device</a>` in a `packages/switchboard-auth-ui/src/` TSX view | `packages/switchboard-auth-ui/src/ui-architecture-gates.unit.test.ts` |
| `M-V12a` | `V12` | Drop one clean-start D1 index (for example `deviceCode_approver_pending_idx` or `person_pending_organization_revision_idx`) from the migration SQL | `d167-query-plan.integration.test.ts` (`EXPLAIN QUERY PLAN` catches missing index `SEARCH`, `SCAN`, or disallowed `USE TEMP B-TREE`) |
| `M-V12b` | `V12` | Change `signInQueryOptions` `staleTime` from `0` to `15_000` (or Central `staleTime` from `15_000` to `0`) in `person-link-query-factories.ts` | `person-link-query-factories.unit.test.ts` |

## Known limits & open boundaries

- **Hosted Cloudflare edge & custom domains (`A4`):** Local loopback HTTPS with synthetic SPKI pinning does not establish live custom-domain TLS, Cloudflare edge caching, production Service Binding wiring (`AUTH_HTTP`, `AUTH_BFF`, `AUTH_JWKS`, `COMPOSER_PROXY`, `COMPOSER_REQUESTS`), or secret provisioning (`APP_SESSION_KEYS`, `APP_OAUTH_CLIENT_SECRET`, `AUTH_END_SESSION_SIGNING_KEY`).
- **Physical devices & third-party OAuth:** Headless Chromium with a virtual WebAuthn authenticator and stand-in Central does not establish physical iOS Safari cookie/bfcache behavior, hardware passkeys, live third-party GitHub/Linear/Slack connector OAuth callbacks, or live Cloudflare Access + `admin.` Worker / `VO-R7` per-operation `at+jwt` minting (`MP2b/DEL-VO-3`).
- **Cross-repo Central rollout & production D1 latency (`A5`, `initiative/D165`):** Dual-origin `CENTRAL_ALLOWED_WEB_ORIGIN` cutover and narrowing live in `agentswitchboard/agent-collaboration` (`V11`) and staging verification under `RELEASE.md`. Post-WP2 performance benchmarks measure real Cloudflare D1 production read-replication latency deltas.
