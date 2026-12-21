# Dual host, machine login and fail-closed staging

Load this reference (from `<policy-revision>`) when a change touches `packages/sign-in-core/**` (other than `src/pages/**`), `packages/sign-in-host-cloudflare/**`, `packages/app-host-cloudflare/**` (read §1 Wrangler templates, §4 and §5), `packages/sign-in-host-node/**`, `packages/sign-in-owner-cli/**`, `packages/sign-in-platform-web/**` or a Wrangler template. Apply §5 to portable core and cryptographic changes too. Every item names the source to open on `<target>`.

## 1. Dual-host parity: workerd + D1 vs Node + SQLite

One shared handler in `packages/sign-in-core` serves two hosts, and each host injects a `SignInPlatform` (`packages/sign-in-core/src/contracts/sign-in-platform.ts`):

| Concern | workerd + D1 | Node + SQLite |
| --- | --- | --- |
| Host package | `packages/sign-in-host-cloudflare` | `packages/sign-in-host-node` |
| Atomic writes | `createD1AtomicRunner` (`src/sign-in-database.ts`) | `connection.transaction(...).immediate()` (`src/sign-in-database.ts`) |
| Read consistency | `binding.withSession('first-primary')` | One local connection |
| HTTP ingress | The Worker `Request` | `startNodeSignInListener` (`src/sign-in-http-listener.ts`) |

Check:

- **Clock injection.** Each new time decision reads `platform.clock.now()`, which returns epoch milliseconds, and converts it with `Math.floor(ms / 1000)` where seconds are compared. Sign-in **server-core** (`packages/sign-in-core/src` server modules, S6) may not read the real clock or ambient runtime globals; the AST/type-checker audit (`scripts/audit-portal-architecture.ts`) allows `Date` only as `new Date(value)` (locally declared bindings such as a parameter named `crypto` are distinct from ambient globals). Better Auth internals that use their own `new Date()` must not decide machine-token outcomes; that is why `handleAtomicMachineRefresh` replaces the stock refresh grant for machine clients.
- **Atomics without transactions.** `packages/sign-in-core/src/better-auth/authorization-fenced-adapter.ts` builds the stock Drizzle adapter with `transaction: false` and routes every fenced member, organization and session write through `createAuthorizationFenceMutations`.
  - A new multi-statement write is one `AtomicStatementGroup` passed to `platform.runAtomically`.
  - `{ kind: 'failed', reason: 'database-error' }` maps to an unavailable answer, never to a refusal.
  - A read-then-write sequence or a second `runAtomically` call for one logical change is Blocking.
- **Race convergence.** Concurrency is decided in SQL, not by reading first. `commitMachineRefreshRotation` (`packages/sign-in-core/src/storage/machine-refresh-store.ts`) updates `WHERE id = ? AND revoked IS NULL`, then conditionally inserts with `INSERT ... SELECT` keyed on that update. A change that turns this into an unconditional insert, or that inspects rows outside the batch, can leave two active successors.
- **D1 sessions.** Database access goes through the injected `openDatabase` factory, so `withSession('first-primary')` stays in force (`sign-in-database.unit.test.ts` expects `['first-primary', 'first-primary']`). Reaching the raw `DB` binding directly drops read-after-write consistency.
- **Node listener refusals.** `packages/sign-in-host-node/src/sign-in-http-listener.ts` (`receiveRequest` / `receiveRequestHead`) constructs and validates the request head first and bypasses body handling for `GET` and `HEAD`. In the **body-bearing branch** (after head validation, before handing the request to the shared handler), it enforces pre-route bounds in fixed precedence order:
  1. Oversized declared `Content-Length` past the route limit → `413 request-too-large` (runs first in the body-bearing branch).
  2. `Upgrade` exemption: a mint `POST` carrying `Upgrade` bypasses the listener's repeated-`Content-Type` refusal so it reaches the shared route (`403 upgrade-refused` in `person-link/person-link-mint-route.ts` and `staging-verification/staging-verification-request.ts`), unless refused by the body limit. `shouldUpgradeCallback: () => false` ensures Node never answers `101`.
  3. Repeated mint `POST` `Content-Type` (`(request.headersDistinct['content-type']?.length ?? 0) > 1`, when `!head.headers.has('upgrade')`) → `415 content-type-refused`. Node's `headers` keeps only the first line, so reading it would see one JSON type where the client sent two.
  4. Streamed-body limit (`readBoundedBody`) → `413 request-too-large` before the shared handler runs.
  - On the staging verification entry, repeated `Authorization` or `Content-Type` lines are comma-joined the way a Worker sees them, so the shared decision refuses the ambiguity.
  - Once past the listener, `person-link/person-link-mint-route.ts` applies its own route ordering (method `405` → `Upgrade` `403` → request shape → `Content-Type` `415` → body).
  - A new header read on Node that uses `headers` where a repeat matters, or a change to either the body-bearing pre-route precedence or the mint route's ordering, is a parity finding.
- **Startup guards.** `nodeSignInSettingsSchema` in `sign-in-node-host.ts` requires a loopback bind for staging entry. It accepts a direct HTTP loopback issuer or, under D17, a canonical HTTPS tailnet issuer with the trusted loopback `x-forwarded-for` policy. Check the socket peer and authority rules below as well as the settings schema. Weakening the loopback bind or the trusted-proxy requirement for a tailnet issuer is Blocking.
- **Tracked generated contracts.** Use each sibling provenance test to check the vendored file against its recorded digest. Separately compare the file with the producer at the commit and source path recorded in its provenance. Report an unavailable producer comparison as unverified. `.gitignore` ignores `*.gen.ts` and explicitly exempts Person Link. Git also tracks the Central sign-in contract.
  - `packages/sign-in-core/src/central-link/generated/central-sign-in.gen.ts` uses `central-sign-in-provenance.unit.test.ts`.
  - `packages/sign-in-core/src/person-link/generated/central-person-link.gen.ts` uses `central-person-link-provenance.unit.test.ts`. Check the upstream commit in `central-person-link-provenance.ts` under §5.
- **Wrangler public templates.** Keep the tracked `wrangler*.example.jsonc` templates distinct and placeholder-only:
  - `packages/sign-in-host-cloudflare/wrangler.example.jsonc` carries synthetic placeholders only: `"database_name": "replace-with-sign-in-database"`, placeholder `database_id` `00000000-0000-4000-8000-000000000000`, example Worker name `agent-sign-in-example` and a documented test Turnstile site key.
  - `packages/app-host-cloudflare/wrangler.example.jsonc` declares no D1 or Durable Object bindings; it carries synthetic placeholders (`agent-app-example`, `replace-with-auth-worker`, `replace-with-composer-worker`, `replace-with-registered-web-client`, synthetic rate-limit `namespace_id: "4001"`, `.invalid` origins in `APP_CONFIGURATION`) and keeps `APP_SESSION_KEYS` and `APP_OAUTH_CLIENT_SECRET` in `secrets.required`.
  - `packages/composer-proxy/wrangler.example.jsonc` names `agent-composer-proxy-example` and `dist/worker.js`. Verify `compatibility_date` is `2026-08-15`, `compatibility_flags` contains only `nodejs_compat`, and both `workers_dev` and `preview_urls` are false. Keep `vars` empty and only the name `OPENROUTER_API_KEY` in `secrets.required`. Never include a value.
  - `packages/tool-host-cloudflare/wrangler.example.jsonc` has no D1 block and no Turnstile key; it carries only synthetic placeholders (example Worker/service names and `.invalid` / `replace-with-*` `vars`).
  - `packages/tool-host-cloudflare/wrangler.mcp-portal.example.jsonc` is a stateless portal example with `VAULT_DISPATCH` only and no secrets, Durable Objects or routes.
  - A real account ID, D1 database name or ID, route, zone or deployed Worker name in a tracked file is Blocking. Deployment-specific `wrangler.jsonc` files are not matched by `.gitignore`, so keeping them untracked is an active review check.
  - Secrets live in `.dev.vars` (ignored by Git) or the platform's secret store, never in `vars`.

Proof: match host receipts to what the suite actually executes and what the PR claims (`local-auth-harness.ts` resolves `options.host` before `SIGN_IN_TEST_HOST` and defaults to `cloudflare`):
- **Env-selectable dual-host suites** (`startLocalAuthHarness` without a pinned `options.host`, e.g., `machine-refresh-resilience.host.e2e.test.ts`, `people-passkey-page.host.e2e.test.ts`): run twice (`SIGN_IN_TEST_HOST=cloudflare` and `SIGN_IN_TEST_HOST=node`); CI runs only the `cloudflare` default.
- **Fixed-host suites** (pinning `options.host`, e.g., `sign-in-jwks-entry.host.e2e.test.ts` pinning `cloudflare` for a Worker service binding): re-running with `SIGN_IN_TEST_HOST=node` still runs Cloudflare; accept only for that host-specific claim and never count it as Node proof.
- **Self-parameterized dual-leg suites** (explicitly running both `better-sqlite3` and `d1-workerd` in one run — via `storage-cases/dual-storage-test-host.ts` such as `device-redemption.hegel.host.e2e.test.ts` or via an explicit loop such as `fuzz/organization-sequences.host.e2e.test.ts` + `fuzz/organization-sequence-host.ts`): run once and confirm both observed legs.
- **Standalone loopback fixtures** (binding their own HTTP server and ignoring `SIGN_IN_TEST_HOST`, e.g., `m2-approvals-fixture.host.e2e.test.ts`): run once.

### Nested sign-in and revocation retries

When an approval starts an inner sign-in, force the inner request to fail after outer state exists. Check cleanup preserves the outer session and request state. On success, copy back only committed organization IDs. For scoped revocation drains, make a second organization's backed-off work due. Verify prioritizing the fresh commit preserves a global due scan and observe both organizations progress without another request.

## 2. Machine refresh resilience

The governing spec is `docs/specs/2026-12-02-machine-refresh-resilience.md`, and the constants are in `packages/sign-in-core/src/machine-login/machine-token-policy.ts`:

| Constant | Value | Review question |
| --- | --- | --- |
| `MACHINE_TOKEN_CLOCK_SKEW_SECONDS` | `5` | Does every future-time check (`decidedAt`, `iat`) allow `+5s`, and no more? |
| `MACHINE_TOKEN_REDEMPTION_WINDOW_SECONDS` | `60` | Is a decision older than `60s` refused as unavailable, not as invalid? |
| `MACHINE_ACCESS_TOKEN_TTL_SECONDS` | `3600` | Is `exp <= iat + 3600` and `exp <= grantExpiresAt`? |
| `MACHINE_REFRESH_TOKEN_TTL_SECONDS` | `2_592_000` | Is the successor's expiry `iat` plus 30 days? |
| `MACHINE_REFRESH_REPLAY_WINDOW_SECONDS` | `300` | Does the replay window still clearly exceed the Router's `30s` token-request timeout? |
| `MACHINE_TEMPORARY_UNAVAILABLE_RETRY_AFTER_SECONDS` | `5` | Does every `503` carry a numeric `Retry-After` (defaulting to `5`)? |

The `30s` timeout belongs to the Router's machine-enrollment client, not to this repository. It is named in the spec and in the V3 test title. If the replay window shrinks, or the client timeout grows, so that the window stops clearly exceeding the timeout, a stalled response wipes a healthy family. That is Blocking.

Check:

- **Transient faults map to `503` (machine-classified requests only).** For machine-classified requests on `/api/auth/oauth2/token` (`DEVICE_CODE_GRANT_TYPE`, i.e., `urn:ietf:params:oauth:grant-type:device_code`, provisional pre-lookup non-`ownerFleetCliClientId` `refresh_token` candidates while `readMachineEnrollmentClient` is in flight, and confirmed enrolled machine `refresh_token` grants), `machineTokenUnavailableError()` (`better-auth/machine-token-contributor.ts`) is the required released answer for:
  - Central being unavailable or giving an unparsable decision;
  - an enrollment mismatch;
  - a decision that fails `isMachineDecisionCurrent`;
  - signing, encryption, storage and release-fence faults.

  Grade internal errors by their **released HTTP response and persisted family state**: `handleAtomicMachineRefresh` (`better-auth/machine-refresh-rotation.ts`) catches non-`APIError` faults and maps them to `machineTokenUnavailableError()`. An internal helper throwing before that boundary catch is not by itself a defect; a path is Blocking when a transient or internal fault escapes as terminal `400 invalid_grant`, `400 invalid_client`, or `503 sign-in-unavailable` for a machine-classified request, or corrupts rotation state.
- **Pre-classification guard & intentional non-machine controls.** `better-auth/sign-in-http-handler.ts` sets the machine flag for `DEVICE_CODE_GRANT_TYPE`, and provisionally sets it for `refresh_token` grants from clients other than `ownerFleetCliClientId` *before* awaiting `readMachineEnrollmentClient`. A storage fault during that lookup returns `temporarilyUnavailableMachineTokenResponse()`: `503`, `Cache-Control: no-store`, `Pragma: no-cache`, `Retry-After: 5`. Once `readMachineEnrollmentClient` succeeds with `null` (no matching enrollment), the handler clears the candidate flag so ordinary unenrolled refreshes stay non-machine and do not receive a machine retry envelope. Moving the provisional flag after the await brings back `503 sign-in-unavailable` for machine clients, which the Router does not retry cleanly. Conversely, the `ownerFleetCliClientId` control intentionally stays non-machine and returns ordinary `503 sign-in-unavailable` (verified by V2 in `machine-refresh-resilience.host.e2e.test.ts`); do not flag that control as a finding.
- **Error projection.** `response-release/machine-device-response.ts` normalizes any `status >= 500` on the token path to `503 temporarily_unavailable`, preserves a valid numeric upstream `retry-after` or defaults to `5`, and sends only protocol cache and retry headers (`machineResponseHeaders`).
- **Atomic rotation and a single active successor.** In `better-auth/machine-refresh-rotation.ts`:
  - Central is consulted and the response is signed and pre-validated (`validateMachineTokenReleaseCandidate`) *before* `commitMachineRefreshRotation` mutates refresh-family rotation state.
  - `failed` maps to `503`, and the predecessor stays active.
  - `lost-race` re-reads the predecessor and pairs its already-signed, pre-validated JWT with the winner's committed successor `refresh_token` (whereas a later replay in Branch A signs a fresh JWT after consulting Central).
  - Any path that mutates **refresh-family rotation state** (retiring the predecessor, recording replay, inserting a successor) before signing/pre-validation, or that can commit a successor without retiring the predecessor in the same batch, is Blocking. That is distinct from independently authorized Central-directed client disablement (`disableMachineEnrollmentClient` in `machine-token-contributor.ts`, which sets `oauthClient.disabled` on Central refusal or supersession before preparation) and from the Branch A replay-refusal `onRefused` callback (`invalidateFamily` in `machine-refresh-rotation.ts`, which wipes the family when Central refuses an in-window replay).
- **Replay and reuse.** `readMachineRefreshReplay` returns the stored successor token only inside the replay window, and only while that successor is still active and unexpired. Otherwise:
  - reuse calls `invalidateMachineRefreshFamily` (one atomic delete of the access and refresh rows for `(clientId, userId)`) and returns `400 invalid_grant`;
  - an envelope whose organization or enrollment does not match returns `503` without a wipe.
- **Central's live check on replay.** A replay inside the window still calls `decideAndValidateMachineGrant` with `onRefused: invalidateFamily`. A revoked enrollment cannot recover its successor through a retry.
- **Flat V5c refusal.** A Central `refuse` disables the client for `enrollmentNotActive`, `superseded` and `idleExpired`, and throws `invalid_grant` with an internal `reason`. `releasedMachineError` releases only `{ error }` on the token path, so the public body is exactly `{"error":"invalid_grant"}`. A later refresh with the disabled client returns `400 invalid_client`. Leaking `reason`, or any Central detail, into the token response is Blocking.
- **TTL separation (V6).** `better-auth/oauth-provider-configuration.ts` sets `accessTokenExpiresIn` to `MACHINE_ACCESS_TOKEN_TTL_SECONDS` only when `machineLogin` is configured. `m2mAccessTokenExpiresIn` and the person and agent `scopeExpirations` stay at `accessTokenSeconds`, which the schema caps at `300`. A change that lifts person or agent tokens above `300`, or clamps machine tokens back to `300`, is Blocking.
- **The 3600s window and the open B3 surface.** A machine access token can stay valid for up to `3600s` after Central revokes the enrollment. Refusing a protected operation after revocation is future B3 work, and `.agents/skills/verify-auth/SKILL.md` lists it as the open "Machine revocation (B3)" journey. The "Machine login" journey covers device login and refresh, including refresh refusal after revocation. A PR must not describe revocation as immediate, and must not close the "Machine revocation (B3)" row, unless it ships and proves the B3 refusal.

Proof: `packages/sign-in-test-support/src/machine-refresh-resilience.host.e2e.test.ts` oracles V1–V6 (V3 advances the controlled clock `35s`, V5a advances it `301s`, V4 races two refreshes with `Promise.all`) on both host legs, plus the unit suites beside each edited module (`machine-token-policy.unit.test.ts`, `machine-refresh-rotation.unit.test.ts`, `machine-token-release.unit.test.ts`, `machine-device-response.unit.test.ts`).

## 3. Fail-closed staging options

- **Canonical staging issuers.** Check the raw configured origin in `isStagingVerificationIssuer` (`packages/sign-in-core/src/contracts/deployment-configuration.ts`). The allowlist is exact loopback (`localhost`, `127.0.0.1`, `[::1]`) over HTTP or HTTPS, default-port HTTPS with one or two labels before `workers.dev`, and HTTPS `<machine>.<tailnet>.ts.net` with exactly two labels before the suffix under D17. Tailnet and loopback origins can use custom ports. Alternate spellings, trailing dots, credentials, paths, query strings and fragments are refused. Both DNS classes refuse punycode labels.
- **Entry offering and request checks.** Require explicit opt-in and a separate staging credential distinct from `AUTH_SECRET`. The request path and origin must match the offering, and a supplied Host header must match the request authority. The session handler checks the configured issuer and request again before it checks the bearer or touches storage.
- **Node ingress.** Require both socket ends on loopback. Direct HTTP derives the origin from one plain Host header and refuses proxy headers. HTTPS tailnet ingress requires a listed loopback proxy peer under the `x-forwarded-for` policy. Require one `Host` and one `X-Forwarded-Host` equal to the issuer authority, one `X-Forwarded-Proto: https` and one `X-Forwarded-For` equal to the resolved client address. Refuse `Forwarded`, `Via` and `X-Forwarded-Port`. Untrusted ingress reaches the ordinary 404 path.
- **Production configuration.** `getagentswitchboard.com`, `getagentswitchboard.dev` and their subdomains are refused as entry issuers. Node startup and Worker configuration also refuse any supplied staging credential there with the entry flag absent. Production Worker configuration keeps the staging secret and entry setting absent, with `workers_dev` and preview URLs disabled.
- **Owner authority.** Staging-only options, including Turnstile-disabled modes, must fail closed on custom and production domains at configuration parse and at request time on each host. Cite explicit owner approval in the PR for any change that widens the issuer allowlist, weakens distinct-credential or exact-origin enforcement, adds a hostname pattern, or makes Turnstile optional on a non-loopback issuer. Without that approval the change is Blocking.
- **Turnstile stays coupled to the issuer.** `turnstile.kind: 'local'` requires a loopback issuer, and `'deployed'` forbids one. A deployed configuration also requires a `wss://` `centralWebSocketOrigin`.

Proof:
- `packages/sign-in-core/src/contracts/staging-verification-configuration.unit.test.ts` (schema tests for accepted and refused issuer forms, including custom-domain refusals);
- `packages/sign-in-core/src/better-auth/staging-verification-entry.unit.test.ts` (missing/reused credentials and mismatched staging-eligible origins returning the generic unoffered response with no session);
- `packages/sign-in-host-node/src/sign-in-node-host-staging-verification.integration.test.ts` (direct loopback, trusted Serve ingress and bind rules);
- and the staging journey's open status in `verify-auth` stays as it is until BG staging exists.

## 4. Split-origin hosted app Worker (`packages/app-host-cloudflare`)

`packages/app-host-cloudflare` serves the everyday signed-in `app.` SPA and its same-origin BFF while `auth.` retains canonical sessions, memberships, factors, signing keys and authorization fences (`packages/app-host-cloudflare/README.md`).

Check:

- **Stateless boundary & `AuthBff` seam (Blocking).** The app Worker binds no D1 database or Durable Object (`wrangler.example.jsonc`, `src/worker-configuration.ts`). Every privileged BFF route and `/api/ui/compose` checks live auth state through `AUTH_BFF` (`createAuthBffService` in `packages/sign-in-core/src/better-auth/auth-bff-service.ts`, contracts in `auth-bff-contracts.ts`, exposed via the `AuthBff` WorkerEntrypoint adapter `packages/sign-in-host-cloudflare/src/auth-bff-entrypoint.ts`) rather than trusting cached permissions in the app cookie.
- **Confidential web OAuth2/PKCE & step-up callback (`src/oauth-routes.ts`, Blocking).**
  - `/auth/login` and `/auth/step-up` reject duplicate query parameters and non-canonical `returnTo`, mint 32-byte `state` and `codeVerifier`, and compute `S256` PKCE `code_challenge`. `/auth/step-up` binds `requiredAcr`/`maxAge` (defaults `urn:switchboard:2fa:any`/`300`) inside `__Host-sb_oauth_tx`; `fresh=1` is admitted only on `/auth/step-up` with `acr_values=urn:switchboard:2fa:passkey` and no `max_age`, fixing `maxAge = 60` and binding `minAuthTime = Math.floor(issuedAt / 1000)` inside `__Host-sb_oauth_tx`. `/auth/login` binds none of these step-up fields.
  - `/auth/callback` verifies exact `state`, rejects a supplied `iss` that differs from `authOrigin` (an absent `iss` is accepted), exchanges the code over `AUTH_HTTP` with `client_secret_basic`, rejects any `refresh_token` (`z.never()`), verifies the JWT over `AUTH_JWKS` pinning `EdDSA`, `typ: 'at+jwt'`, `issuer`, `audience: appOrigin`, lifetime `<= 300s` with no future `iat`, enforces `requiredAcr`/`maxAge` step-up freshness and refuses tokens with `second_factor_at < transaction.minAuthTime` (`401`), and confirms live `AUTH_BFF.verifySession` admission (including `not-member`) before sealing `__Host-sb_app_session`. Weakening any of these checks is Blocking.
- **Sealed host-only cookies and key rotation (`src/session-cookie.ts`, Blocking).**
  - `__Host-sb_app_session` (7-day cap `appSessionLifetimeMs = 604_800_000`, clamped to `authSessionExpiresAtMs`) and `__Host-sb_oauth_tx` (5-minute cap `oauthTransactionLifetimeMs = 300_000`) use `HttpOnly; Secure; SameSite=Lax; Path=/` with no `Domain=` attribute.
  - AEAD AAD binds cookie purpose and `appOrigin` so an OAuth transaction cookie cannot open as a session handle and one origin's cookie cannot replay on a sibling origin.
  - `APP_SESSION_KEYS` holds one or two 32-byte base64url keys: the first seals new cookies and all retained keys decrypt during rotation. Removing a key immediately invalidates cookies sealed by it.
- **Same-origin CSRF wall and canonical `returnTo` (`src/csrf-wall.ts`, `src/return-to.ts`, Blocking).**
  - Every state-changing app request passes `appMutationIsSameOrigin`: exact `Origin === appOrigin`, `Sec-Fetch-Site === 'same-origin'`, and no `Authorization` header.
  - `returnToSchema` admits only canonical relative paths starting with `/` (rejecting `//`, backslashes, `#` fragments and control characters).
- **Bindings, document recovery, CSP/clock scope and isolate caching (`src/index.ts`, `src/bff-proxy.ts`, `src/worker-configuration.ts`).**
  - Keep the four Service Bindings (`AUTH_HTTP` token endpoint, `AUTH_BFF` `AuthBff` WorkerEntrypoint, `AUTH_JWKS` `SignInJwks`, `COMPOSER_PROXY`) and the `COMPOSER_REQUESTS` rate-limit binding (`limit()` interface; template `limit: 20` / `period: 60`s) distinct.
  - Document `GET` loads that meet `session-revoked` or `session-expired` clear `__Host-sb_app_session` (`Max-Age=0`) and `303` to `/auth/login?returnTo=...`; `not-member` redirects `303` to `authOrigin + '/owner-ready'` instead of returning raw JSON (Blocking). Other `AuthBff` refusals (`rate-limited`, `role-insufficient`, `second-factor-required`, `unavailable`) map via `appBffRefusal` (`src/bff-proxy.ts`, called from `src/index.ts`).
  - `POST /auth/sign-out` clears the app cookie idempotently (`200` JSON or `303` redirect) even when the canonical auth session is already revoked or expired.
  - Non-SPA document paths (`/favicon.ico`, `/robots.txt`, unknown static paths) return local `404` with `Cache-Control: no-store` without calling `AuthBff`.
  - Signed-in documents render through `renderSignedInAppContext` (`sign-in-core` zero-SSR + `pageContentSecurityPolicy` using the schema-checked `APP_CONFIGURATION.centralWebSocketOrigin`); `/signed-out` intentionally serves plain text with `default-src 'none'; frame-ancestors 'none'`. `createAppRequestHandler` accepts injected `now`/`crypto` for tests and defaults to Worker-edge `Date.now`/`crypto` at `export default { fetch }` (outside `sign-in-core` S6; S7 still governs `split-origin-app-host.host.e2e.test.ts`).
  - Isolate configuration memoization keys on all three raw config/secret strings (`APP_CONFIGURATION`, `APP_SESSION_KEYS`, `APP_OAUTH_CLIENT_SECRET`) and never caches per-request bindings across invocations.

Proof:
- `packages/app-host-cloudflare/src/session-cookie.unit.test.ts` (Node Vitest: caps, expiry, AAD, host-only attributes, rotation and cross-purpose rejection);
- `packages/app-host-cloudflare/src/csrf-wall.unit.test.ts` (Node Vitest: complete mutation wall and `returnTo` rejections);
- `packages/app-host-cloudflare/src/app-request-handler.unit.test.ts` (Node Vitest: malformed input refusal, document recovery, idempotent sign-out, local non-SPA `404` and isolate config memoization — runs under Node WebCrypto and does not substitute for workerd proof);
- `packages/sign-in-test-support/src/core-tests/first-party-web-oauth.integration.test.ts` and `packages/sign-in-test-support/src/core-tests/split-origin-routing.integration.test.ts` (when OAuth/callback, `AuthBff`, or split-origin routing changes);
- `packages/sign-in-test-support/src/split-origin-app-host.host.e2e.test.ts` (fixed-host Cloudflare workerd + real HTTPS Chromium on distinct sibling origins; run once for its Cloudflare claim and never counted as Node proof);
- the V8/V9 observations of the `Split-origin hosted app & D167 hygiene (V8, V9, V10, V12)` entry in `.agents/skills/verify-auth/SKILL.md` ([references/split-origin-app-host.md](../../verify-auth/references/split-origin-app-host.md); V10/V12 only when their surfaces change), plus observed behavioral red/restore for added or modified high-risk guards (for example `M-V9a`/`M-V9b` in `references/split-origin-app-host.md`, or single-line isolated-scratch mutants naming the unit or e2e assertion turned red for guards without a named probe such as callback checks in `src/oauth-routes.ts`, `returnToSchema`, and AAD purpose binding; `verification/security-checks.ts` has no app-host controls yet).

## 5. Post-quantum cryptography, D1 writes and key lifecycle

For each changed key, manifest, TLS path, ticket, JWT or digest, compare issuance with verification on both hosts. Trace where the host injects crypto and storage. In `state-machine-core` and `tool-vault-core`, reject imports of host drivers and reads of ambient time, IDs or entropy.

- Under D130, check imports, algorithm literals and dependency changes for `ED25519`, `Ed25519KeyPair`, `ed25519`, `ECDSA_P256`, P-384, RSA, `ring` and `SHA256`. Reject new internal signing or integrity uses. Require ML-DSA-65 with explicit `alg` and `kid`, hybrid TLS 1.3 `X25519MLKEM768`, AES-256-GCM, SHA-512, HKDF-SHA512 and HMAC-SHA512. Keep 32-byte FIPS 204 seeds out of PEM files and clear temporary key buffers.
- Match each exception to its protocol field. D169 allows Web Push VAPID ES256/P-256 and RFC 8291 with hybrid TLS, 5–15 minute per-push JWTs, a compile-time payload allowlist excluding secrets and key metadata that records the algorithm. Keep PKCE S256, DPoP `jkt` and `ath`, TOTP and WebAuthn at their external boundaries. Existing Better Auth, app callback and CLI compatibility expires at PQ2. Reject extensions.
- For the PQ cutover, inspect Worker `webcrypto_modern_algorithms` configuration and the actual WebCrypto ML-DSA-65 operation. Require `extractable: false` for signing keys, `getPublicKey()` for publication and a typed `id: "jwt"` plugin without casts. Check JWKS output and reject mismatched identifiers on both hosts.
- Force a conditional D1 update to affect zero rows. Later statements can still run. Verify every dependent statement checks the guard row for this `attempt_id` and `op_id`, inspect affected counts and confirm no dependent effects. Replay a stale attempt and compare with SQLite. Restore older state and prove the `restore_epoch` fence prevents key resurrection. Track 120-day statement expiry separately from token expiry.
- Under D174, require owner-only organization signing-key lifecycle actions through the UI with fresh WebAuthn passkey step-up (at most 60 seconds). Test the boundary and a stale proof. Reject one-hour reuse and machine CLI access.
- In `packages/app-host-cloudflare/src/oauth-routes.ts`, follow the requested age into `transaction.maxAge` and callback validation of `second_factor_at`. Demand separate observed behavioral failures and restored passes for each changed guard. When the target uses `fresh=1` or `minAuthTime`, remove each independently and show that a reused login or pre-request authentication would pass. Record absent guards explicitly. Never credit a different age check as proof of either.
- For `central-person-link-provenance.ts`, require an upstream `git merge-base --is-ancestor <pinned-sha> origin/main` exit of zero against a current upstream ref. Record the two SHAs. A reachable feature branch alone leaves the pin unverified.
