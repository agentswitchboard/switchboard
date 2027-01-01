# Design Specification: Machine Refresh-Token Resilience (`switchboard-public`)

- **Date:** 2026-12-02
- **Branch:** `fix/machine-refresh-resilience`
- **Status:** Superseded in part by PR #231. The fixed 300-second replay window below is replaced by one rule for machine and person CLI refresh chains: a rotated token stays replayable while its successor is unused and unexpired, and reuse after that ends the chain. `503 temporarily_unavailable` (`Retry-After: 5`) now also covers person CLI refresh faults. Apart from a note on that window’s constant, the text below is as written on 2026-12-02.
- **Scope:**
  - `packages/sign-in-core/src/better-auth/**`
  - `packages/sign-in-core/src/machine-login/**`
  - `packages/sign-in-core/src/response-release/**`
  - `packages/sign-in-core/src/storage/**`
  - `packages/sign-in-test-support/**`
  - `docs/specs/2026-12-02-machine-refresh-resilience.md`

---

## 1. Problem Summary & Observed Failure Pattern

Enrolled machines running the machine-enrollment client (`switchboard-machine-enrollment`) can permanently terminate enrollment (`state = "ended"`, `why = {"kind":"refreshRefused"}`) without any owner revocation when sign-in emits `400 invalid_grant` on a transient cross-isolate clock skew, internal fault, or rotation race:

- After rotating cleanly for many consecutive cycles, a machine presents its latest active refresh token (`rotatedAt = null`, `revoked = null`, `expiresAt` far in the future) with `oauthClient.disabled = false`.
- Sign-in returns `400 {"error":"invalid_grant"}` without touching `oauthRefreshToken` and without disabling `oauthClient`.
- Because `switchboard-machine-enrollment` treats `(400, "invalid_grant")` as terminal, enrollment ends permanently until an operator manually re-enrolls the machine.

### Client Response Contract (`switchboard-machine-enrollment`)

- Success (`200 OK`): strict schema (`deny_unknown_fields`) accepting `expires_in` in `1..=3_600`, `token_type: "Bearer"`, `scope: "offline_access"`, and `machine_client_id`.
- Refusal / retry (`deny_unknown_fields` with `{ error, reason? }`):
  - `(503, "temporarily_unavailable")` (and `429`) → transient unavailable → safe retry with `Retry-After` backoff.
  - `(400, "invalid_grant")` → **terminal** `EnrollmentEnd::RefreshRefused`.
  - `(400, "invalid_client")` → **terminal** `EnrollmentEnd::RefreshClientDisabled`.
  - Any other `5xx` status or unknown `503` error code (such as `sign-in-unavailable`) → unexpected-status protocol fault (latches per-generation error state instead of backing off cleanly).

---

## 2. Root-Cause Analysis (Three Coupled Defects + Concurrent-Race Trigger)

### Defect A: Zero Clock-Skew Tolerance + Terminal `400 invalid_grant` on Internal Faults

1. **`packages/sign-in-core/src/better-auth/machine-token-contributor.ts`**:
   - Previously checked `decision.decidedAt > now || now > decision.decidedAt + 60 || decision.grantExpiresAt <= now || decision.grantExpiresAt > decision.decidedAt + 3600` and threw `APIError('BAD_REQUEST', { error: 'invalid_grant' })`.
   - Ran **before** Better Auth touched `oauthRefreshToken` and **without** disabling `oauthClient`, matching the observed failure signature (active refresh row, enabled client, terminal `400 invalid_grant`).
   - Across distributed isolates (edge Worker and Durable Object), `Date.now()` is clamped per I/O turn and host clocks can differ by 1–2 seconds or straddle a 1-second `Math.floor` boundary. Even `+1s` triggered `decision.decidedAt > now` and emitted terminal `400 invalid_grant`.
2. **`packages/sign-in-core/src/better-auth/machine-token-release.ts`**:
   - Repeated zero-skew checks (`claims.iat > now`, `now < props.state.decidedAt`), and its `catch` block turned **every** internal, release-fence, signing, parse, or redemption-window failure into `400 { error: 'invalid_grant' }`.
3. **`packages/sign-in-core/src/response-release/machine-device-response.ts` & `packages/sign-in-core/src/better-auth/sign-in-http-handler.ts`**:
   - A `500` from the provider kept status `500` instead of normalizing to `503 temporarily_unavailable`, and an uncaught exception (including a storage fault during pre-classification lookup) returned `503 { error: 'sign-in-unavailable' }`, which the client latches instead of retrying cleanly.

### Defect B: Non-Atomic D1 Rotation, Zero-Grace Reuse Wipe, & Concurrent Refresh Race

In `@better-auth/oauth-provider@1.7.11`:
1. **Three non-atomic D1 writes** (`authorization-fenced-adapter.ts` disables interactive transactions because D1 lacks `BEGIN/COMMIT`):
   - `createRefreshToken` runs `incrementOne` (sets `revoked = rotatedAt`), then `create` (inserts successor) as two separate queries, and `createUserTokens` runs `storeRefreshTokenRotationReplay` as a third separate `update` afterwards.
   - `createUserTokens` runs `Promise.all([createJwtAccessToken, createRefreshToken])`, so a signing failure after `incrementOne` permanently burns the predecessor.
2. **Concurrent refresh race emits `400 invalid_grant`**:
   - When two overlapping refreshes read the same active `oauthRefreshToken`, the loser fails `incrementOne` and Better Auth immediately throws `400 invalid_grant` without checking for a committed replay.
3. **Why enabling Better Auth's `refreshTokenReuseInterval` alone is insufficient**:
   - Better Auth's replay branch skips `contributeMachineTokenClaims` (never consulting Central for live revocation and leaving `requestState.machineToken = { kind: 'none' }`), uses raw `new Date()` instead of `platform.clock`, and causes `releaseMachineTokenResponse` to reject the replay.
   - Furthermore, if a retry arrives between `incrementOne` and `storeRefreshTokenRotationReplay`, `rotationReplayResponse` is still `null`, causing `400 invalid_grant`.

### Defect C: Machine Access-Token TTL Clamped to 300s (`min(300, 3600)`)

- `provider-configuration.ts` set global `accessTokenExpiresIn: props.configuration.accessTokenSeconds` (`300`) while `machineAudience` set `accessTokenTtl: 3600` (matching `machine-client-store.ts`, `machine-token-contributor.ts`, `machine-token-release.ts`, and the client's `1..=3_600` validation).
- Better Auth computes `Math.min(scopeExpiresAtSeconds, resourceExpiresAtSeconds)`, clamping machine tokens to `300s` (288 rotations/day instead of 24/day — a 12× exposure amplifier).

### Adjacent Path Audit

- **D1 read-after-write consistency (`packages/sign-in-host-cloudflare/src/sign-in-database.ts`):** Uses `binding.withSession('first-primary')`, routing the first query to primary and pinning subsequent queries in the session.
- **Request validation (`sign-in-http-handler.ts`, `machine-device-requests.ts`):** Returns `400 invalid-request` / `400 invalid_request` (never `invalid_grant`).
- **Rate limiting (`admitSignInRequest`):** Returns `429`, which clients retry safely as unavailable.
- **Concurrent `incrementOne` race in Better Auth:** Eliminated by the atomic machine refresh design below.

---

## 3. Architecture, Contracts & Ownership

All changes live inside `packages/sign-in-core` (with tests in `packages/sign-in-core` and `packages/sign-in-test-support`). **Zero Better Auth `node_modules` patches. Zero D1 schema migrations** (the existing `oauthRefreshToken` table already has `rotatedAt`, `rotationReplayResponse`, and `rotationReplayExpiresAt` columns).

### Policy Constants (`packages/sign-in-core/src/machine-login/machine-token-policy.ts`)

| Constant | Value | Meaning |
| --- | --- | --- |
| `MACHINE_TOKEN_CLOCK_SKEW_SECONDS` | `5` | Maximum bounded forward clock skew tolerated for `decision.decidedAt` and JWT `claims.iat` relative to sign-in `now`. |
| `MACHINE_TOKEN_REDEMPTION_WINDOW_SECONDS` | `60` | Maximum elapsed seconds after `decision.decidedAt` allowed to mint/release a decision (unchanged ceiling). |
| `MACHINE_ACCESS_TOKEN_TTL_SECONDS` | `3600` | Maximum machine access token lifetime (1 hour; matches `machineAudience.accessTokenTtl`, Central's `grantExpiresAt <= decidedAt + 3600`, and client's `1..=3_600`). |
| `MACHINE_REFRESH_TOKEN_TTL_SECONDS` | `2_592_000` | Machine refresh token lifetime (30 days; matches `machineAudience.refreshTokenTtl`). |
| `MACHINE_REFRESH_REPLAY_WINDOW_SECONDS` | `300` | Bounded idempotent retry / concurrent-refresh grace window (5 minutes) after atomic rotation commitment. Materially exceeds the client's `30s` HTTP timeout plus next lease demand / brief network drop so stalled-response timeouts converge instead of wiping the family. (Superseded by PR #231: no fixed window; see Status above.) |
| `MACHINE_TEMPORARY_UNAVAILABLE_RETRY_AFTER_SECONDS` | `5` | Default `Retry-After` header value on `503 temporarily_unavailable` responses. |

### Component 1: Shared Machine Decision Validation & Error Classification (`machine-token-contributor.ts` + `machine-token-policy.ts`)

Extract one shared decision-and-validation helper used by BOTH `contributeMachineTokenClaims` (initial `device_code` grant) AND `handleAtomicMachineRefresh` (`refresh_token` grant):

1. Call `login.decisions.decideMachineToken({ organizationId, enrollmentId, clientId })`.
2. If `reply.kind !== 'answered'`, throw `APIError('SERVICE_UNAVAILABLE', { error: 'temporarily_unavailable' }, { 'retry-after': '5' })`.
3. Parse `reply.decision` via `machineTokenDecisionSchema.safeParse(...)`. If invalid, throw `503 temporarily_unavailable` (`Retry-After: 5`) — never `400 invalid_grant`.
4. If `decision.result === 'refuse'`:
   - If `decision.reason.kind` is `'enrollmentNotActive' | 'superseded' | 'idleExpired'`, call `disableMachineEnrollmentClient(...)`.
   - Throw `APIError('BAD_REQUEST', { error: 'invalid_grant', reason: decision.reason })`.
5. Validate `decision.result === 'grant'` against `now = Math.floor(login.platform.clock.now() / 1000)`:
   - Reject with **`503 temporarily_unavailable` (`Retry-After: 5`)** (never `400 invalid_grant`) if any of:
     - `decision.enrollmentId !== family.enrollmentId`
     - `decision.decidedAt > now + MACHINE_TOKEN_CLOCK_SKEW_SECONDS`
     - `now > decision.decidedAt + MACHINE_TOKEN_REDEMPTION_WINDOW_SECONDS`
     - `decision.grantExpiresAt <= now`
     - `decision.grantExpiresAt <= decision.decidedAt`
     - `decision.grantExpiresAt > decision.decidedAt + MACHINE_ACCESS_TOKEN_TTL_SECONDS`
6. If `decision.superseded !== undefined`, disable the superseded client via `disableMachineEnrollmentClient(...)`.
7. Populate `login.requestState.machineToken = { kind: 'granted', ... }` and return `MachineTokenClaims`.

### Component 2: Release Fence & Error Projection (`machine-token-release.ts`, `machine-device-response.ts`, `sign-in-http-handler.ts`)

1. **`releaseMachineTokenResponse` (`machine-token-release.ts`):**
   - If `!props.response.ok`, delegate to `projectMachineDeviceResponse('/api/auth/oauth2/token', props.response)`.
   - On `200`, validate `props.state.kind === 'granted'`, response schema, `typ === 'at+jwt'`, and JWT claims against `now = Math.floor(props.now() / 1000)` using bounded clock-skew checks:
     - `claims.iat > now + MACHINE_TOKEN_CLOCK_SKEW_SECONDS` (tolerates `claims.iat = now + 1..5`; rejects `> now + 5`)
     - `now + MACHINE_TOKEN_CLOCK_SKEW_SECONDS < props.state.decidedAt` (tolerates `decidedAt = now + 1..5`; rejects `> now + 5`)
     - `now > props.state.decidedAt + MACHINE_TOKEN_REDEMPTION_WINDOW_SECONDS`
     - `now >= props.state.grantExpiresAt`
     - `claims.exp <= now || claims.exp <= claims.iat || claims.exp - claims.iat > MACHINE_ACCESS_TOKEN_TTL_SECONDS`
     - All existing identity/binding checks (`iss`, `aud`, `grant_expires_at`, `principal`, `organization_id`, `client_id`, `azp`, `machine_client_id`, no `sid`, no `workspace_id`).
   - The `catch` block returns:
     ```ts
     Response.json(
       { error: 'temporarily_unavailable' },
       {
         status: 503,
         headers: {
           'cache-control': 'no-store',
           pragma: 'no-cache',
           'retry-after': String(MACHINE_TEMPORARY_UNAVAILABLE_RETRY_AFTER_SECONDS),
         },
       },
     )
     ```
     Never `400 invalid_grant`.
2. **`projectMachineDeviceResponse` (`machine-device-response.ts`):**
   - For `pathname === '/api/auth/oauth2/token'` when `response.status >= 500`, normalize status to `503`, body to `{ error: 'temporarily_unavailable' }`, and ensure `retry-after` is present (preserving valid numeric `retry-after` from `response` or defaulting to `'5'`).
3. **`sign-in-http-handler.ts` (`respondToSignInRequest` `catch` block & pre-classification guard):**
   - Classify `/api/auth/oauth2/token` requests with `grant === DEVICE_CODE_GRANT_TYPE` or `grant === 'refresh_token'` (for non-`ownerFleetCliClientId` callers when `machineLogin` is configured) as machine-token candidates **before** awaiting `readMachineEnrollmentClient(...)`, so even a storage fault *during* pre-classification returns `503 { error: 'temporarily_unavailable' }` with `{ 'cache-control': 'no-store', pragma: 'no-cache', 'retry-after': '5' }` instead of `503 { error: 'sign-in-unavailable' }`. Once `readMachineEnrollmentClient(...)` resolves `null`, clear the flag so non-machine callers retain their normal error path.

### Component 3: Atomic Machine Refresh Rotation (`machine-refresh-store.ts` + `machine-refresh-rotation.ts` + `machine-login-plugin.ts`)

Intercept `POST /api/auth/oauth2/token` for **machine enrollment `refresh_token` grants only** via a `hooks.before` handler in `machine-login-plugin.ts` (running inside Better Auth's request lifecycle after rate-limiting and body parsing, short-circuiting stock `handleRefreshTokenGrant` by returning `context.json(body)` while leaving `device_code`, `authorization_code`, `client_credentials`, and non-machine `refresh_token` grants untouched, and still flowing out through `releaseMachineTokenResponse`).

Widen `MachineLoginProviderProps` (`machine-login-provider-context.ts`) with:
- `platform: Pick<SignInPlatform, 'clock' | 'ids' | 'crypto' | 'runAtomically'>`
- `issuer: string`
- `secret: string` (passed from `provider-configuration.ts` `props.secret`, avoiding untyped access to Better Auth internal `secretConfig`).

#### Execution Sequence (`handleAtomicMachineRefresh`)

1. **Scope check:** Only handle `context.path === '/oauth2/token'` when `body.grant_type === 'refresh_token'` and `body.client_id` is a `machineEnrollment` client (`readMachineEnrollmentClient(...) !== null`). Otherwise return `undefined`.
2. **Client & resource validation (before touching `oauthRefreshToken`):**
   - Validate `client_id` exists in `oauthClient`, is NOT `disabled`, has `tokenEndpointAuthMethod === 'none'`, allows `refresh_token`, and has matching `machineEnrollment` metadata (`metadata.enrollmentId === client.clientId`). Otherwise throw `400 { error: 'invalid_client' }`.
   - Validate optional `resource` (if supplied, must equal `login.configuration.machineAudience`, else `400 invalid_target`) and optional `scope` (if supplied, must equal `'offline_access'`, else `400 invalid_request`). Preserve existing public outer guards and the `knownDeviceError` allowlist unchanged.
   - Verify `oauthResource` for `machineAudience` exists and is not disabled, and `oauthClientResource` links `clientId` to `machineAudience` (else `400 invalid_target`).
3. **Lookup presented refresh token (`machine-refresh-store.ts`):**
   - Hash `body.refresh_token` with `provider.hashToken(body.refresh_token, 'refresh_token')` (compatible with Better Auth's `device_code` initial refresh token).
   - Read `oauthRefreshToken` row by `token = digest` via `login.openDatabase()` (`first-primary` on D1).
   - If missing, `row.clientId !== client.clientId`, `row.expiresAt.getTime() <= nowMs`, `row.referenceId !== `${metadata.organizationId}:${metadata.enrollmentId}``, or stored `scopes`/`resources` do not admit `offline_access` / `machineAudience` → throw `400 { error: 'invalid_grant' }`.
4. **Branch A — Predecessor already revoked (`row.revoked !== null`):**
   - Check if strictly inside the bounded retry window:
     - `row.rotatedAt !== null`
     - `row.rotationReplayExpiresAt !== null && row.rotationReplayExpiresAt.getTime() >= nowMs`
     - `row.rotationReplayResponse !== null`
   - **If OUTSIDE the retry window** (or missing replay envelope):
     - Atomically invalidate the entire refresh-token family for `(client.clientId, row.userId)` via `platform.runAtomically`:
       1. `DELETE FROM oauthAccessToken WHERE refreshId IN (SELECT id FROM oauthRefreshToken WHERE clientId = ? AND userId = ?)`
       2. `DELETE FROM oauthRefreshToken WHERE clientId = ? AND userId = ?`
     - Throw `400 { error: 'invalid_grant' }`.
   - **If INSIDE the retry window:**
     - **Decrypt & validate replay envelope** (`symmetricDecrypt({ key: login.secret, data: row.rotationReplayResponse })`, parsed with strict schema `{ successorId: uuid7, refreshToken: string, organizationId: uuid7, enrollmentId: uuid7 }`).
       - Verify `envelope.organizationId === metadata.organizationId && envelope.enrollmentId === metadata.enrollmentId`.
       - Verify the successor row (`id = envelope.successorId`) **still exists** in `oauthRefreshToken` with `clientId === client.clientId`, `userId === row.userId`, `revoked === null`, and `expiresAt.getTime() > nowMs`.
       - If the successor row is missing or already revoked (meaning the client already rotated past it or the family was wiped), treat as genuine reuse: atomically invalidate the family and throw `400 { error: 'invalid_grant' }`.
       - If decryption fails unexpectedly (internal crypto/key fault), throw `503 temporarily_unavailable` (`Retry-After: 5`) without wiping the family.
     - **Consult Central live** via `decideAndValidateMachineGrant`:
       - Central unavailable or invalid/skewed grant → `503 temporarily_unavailable` (`Retry-After: 5`), leaving successor intact.
       - Central `refuse` → disable client (for `enrollmentNotActive | superseded | idleExpired`), atomically invalidate family, throw `400 { error: 'invalid_grant', reason }`.
       - Central `grant` → mint a fresh EdDSA JWT (`iat = Math.floor(clock.now() / 1000)`, `exp = Math.min(iat + 3600, decision.grantExpiresAt)`) via `signJWT`, populate `login.requestState.machineToken`, and return `context.json({ access_token: freshJwt, refresh_token: envelope.refreshToken, expires_in: exp - iat, expires_at: exp, token_type: 'Bearer', scope: 'offline_access', machine_client_id: metadata.enrollmentId })`.
5. **Branch B — Predecessor is active (`row.revoked === null`):**
   - Confirm `row.userId` exists in `user` table (if missing, throw `400 { error: 'invalid_request' }`).
   - **Consult Central live** via `decideAndValidateMachineGrant` (before touching storage):
     - Central unavailable or invalid/skewed grant → `503 temporarily_unavailable` (`Retry-After: 5`), storage untouched.
     - Central `refuse` → disable client (for `enrollmentNotActive | superseded | idleExpired`), throw `400 { error: 'invalid_grant', reason }`, `oauthRefreshToken` untouched.
   - **Prepare and sign everything before mutating storage:**
     - `nowMs = login.platform.clock.now()`, `iat = Math.floor(nowMs / 1000)`, `exp = Math.min(iat + MACHINE_ACCESS_TOKEN_TTL_SECONDS, decision.grantExpiresAt)`.
     - Check `exp > iat && exp - iat <= MACHINE_ACCESS_TOKEN_TTL_SECONDS` (else `503 temporarily_unavailable`, storage untouched).
     - Sign the EdDSA JWT access token via `signJWT(context, { options: signInJwtOptions({ issuer: login.issuer }), header: { typ: 'at+jwt' }, payload })` with `jti` generated from `login.platform.crypto.getRandomValues`. If signing throws, catch and throw `503 temporarily_unavailable` (`Retry-After: 5`) — storage untouched.
     - Generate `newRefreshToken` (32 random bytes from `login.platform.crypto.getRandomValues`, base64url-encoded), hash with `provider.hashToken(newRefreshToken, 'refresh_token')` → `newTokenDigest`, mint `newRowId = login.platform.ids.nextId()`.
     - Encrypt replay envelope `{ successorId: newRowId, refreshToken: newRefreshToken, organizationId: metadata.organizationId, enrollmentId: metadata.enrollmentId }` via `symmetricEncrypt({ key: login.secret, data })` → `encryptedReplay`. If encryption throws, throw `503 temporarily_unavailable` (`Retry-After: 5`) — storage untouched.
     - Pre-validate the prepared response against the release-fence invariants (`validateMachineTokenReleaseCandidate` shared with `releaseMachineTokenResponse`) before committing. If pre-validation fails, throw `503 temporarily_unavailable` (`Retry-After: 5`) — predecessor stays active.
   - **Commit one atomic batch via `login.platform.runAtomically` (`machine-refresh-store.ts`):**
     - `rotatedAtMs = login.platform.clock.now()`, `replayExpiresAtMs = rotatedAtMs + MACHINE_REFRESH_REPLAY_WINDOW_SECONDS * 1000`, `newExpiresAtMs = (iat + MACHINE_REFRESH_TOKEN_TTL_SECONDS) * 1000`.
     - **Statement 1:**
       ```sql
       UPDATE oauthRefreshToken
       SET revoked = :rotatedAtMs,
           rotatedAt = :rotatedAtMs,
           rotationReplayResponse = :encryptedReplay,
           rotationReplayExpiresAt = :replayExpiresAtMs
       WHERE id = :predecessorId AND revoked IS NULL
       RETURNING id
       ```
     - **Statement 2 (conditional insert — inserts 1 row iff Statement 1 succeeded, 0 rows on concurrent race):**
       ```sql
       INSERT INTO oauthRefreshToken (...)
       SELECT :newRowValues...
       FROM oauthRefreshToken
       WHERE id = :predecessorId
         AND rotatedAt = :rotatedAtMs
         AND rotationReplayResponse = :encryptedReplay
       RETURNING id
       ```
     - **Interpret atomic batch outcome:**
       - `outcome.kind === 'failed'` (transient storage failure — both statements rolled back): throw `503 { error: 'temporarily_unavailable' }` with `Retry-After: 5`. Predecessor remains active.
       - `updated.length === 1 && inserted.length === 1`: **Rotation won.** Set `login.requestState.machineToken` and return `context.json(preparedResponseBody)`.
       - `updated.length === 0 && inserted.length === 0`: **Lost concurrent refresh race.**
         - Re-read `oauthRefreshToken` by `id = predecessor.id` via `login.openDatabase()` (`first-primary`).
         - If row now has `rotatedAt !== null && rotationReplayExpiresAt !== null && rotationReplayExpiresAt.getTime() >= nowMs && rotationReplayResponse !== null`:
           - Decrypt `row.rotationReplayResponse`, confirm its `successorId` row exists and is active (`revoked === null`), and return `context.json({ ...preparedResponseBody, refresh_token: winnerEnvelope.refreshToken })` (already-validated fresh JWT paired with the winner's committed successor `refresh_token`).
         - Otherwise (predecessor was deleted/revoked outside replay window during the race): throw `400 { error: 'invalid_grant' }`.
       - Any invariant mismatch (e.g., `updated.length !== inserted.length`): throw `503 temporarily_unavailable` (`Retry-After: 5`).

### Component 4: Restore Machine Access-Token TTL to 3600s (`provider-configuration.ts`)

In `packages/sign-in-core/src/better-auth/provider-configuration.ts`:
- Set:
  ```ts
  const personScopeExpiration = `${String(props.configuration.accessTokenSeconds)}s`;
  // Better Auth 1.7.11 `toExpJWT` (better-auth/dist/plugins/jwt/utils.mjs:15-19) treats numeric
  // `scopeExpirations` as absolute Unix timestamps and string durations (`"300s"`) as `iat + sec(...)`.
  accessTokenExpiresIn:
    machineLogin === undefined ? props.configuration.accessTokenSeconds : MACHINE_ACCESS_TOKEN_TTL_SECONDS,
  m2mAccessTokenExpiresIn: props.configuration.accessTokenSeconds,
  scopeExpirations: {
    'tool-portal:agent': personScopeExpiration,
    'tool-portal:management': personScopeExpiration,
    'fleet:admin': personScopeExpiration,
  },
  ```
- Non-machine tokens remain capped at `props.configuration.accessTokenSeconds` (`300s`):
  - `managementAudience` (`tool-portal:management`): resource `accessTokenTtl = 300`, `scopeExpirations = "300s"`, release fence `<= 300`.
  - `centralAdminAudience` (`fleet:admin`, `offline_access`): resource `accessTokenTtl = 300`, `scopeExpirations['fleet:admin'] = "300s"`, release fence `<= 300`.
  - Workspace M2M (`tool-portal:agent`): `m2mAccessTokenExpiresIn = 300`, resource `accessTokenTtl = 300`, `scopeExpirations = "300s"`, release fence `<= 300`.
  - `machineAudience` (`offline_access` only): `accessTokenExpiresIn = 3600`, resource `accessTokenTtl = 3600` → both initial `device_code` and `refresh_token` issue up to `3600s` (capped by `decision.grantExpiresAt` on refresh).

---

## 4. File Map

| File | Action | Responsibility |
| --- | --- | --- |
| `packages/sign-in-core/src/machine-login/machine-token-policy.ts` | **New** | Shared policy constants (`5s` skew, `60s` redemption window, `3600s` access TTL, `30d` refresh TTL, `300s` replay window, `5s` Retry-After) and pure decision/release time-window predicates. |
| `packages/sign-in-core/src/storage/machine-refresh-store.ts` | **New** | Drizzle queries & `platform.runAtomically` batches: read refresh token by digest/id, verify machine client/resource link, atomic retire+insert+replay batch, atomic family invalidation. |
| `packages/sign-in-core/src/better-auth/machine-refresh-rotation.ts` | **New** | Atomic machine `refresh_token` handler: pre-validate & sign before commit, atomic batch commit, concurrent-race loser convergence onto winner's successor, bounded-window dropped-response replay with live Central check & active-successor check, out-of-window reuse family wipe. |
| `packages/sign-in-core/src/better-auth/machine-token-contributor.ts` | **Edit** | Share `decideAndValidateMachineGrant` with bounded `5s` skew tolerance and `503 temporarily_unavailable` (`Retry-After: 5`) for internal/clock/invariant faults (never `400 invalid_grant`). |
| `packages/sign-in-core/src/better-auth/machine-token-release.ts` | **Edit** | Bounded `5s` skew tolerance on `claims.iat` and `props.state.decidedAt`; release-fence failures return `503 temporarily_unavailable` with `Retry-After: 5` (never `400 invalid_grant`); export pure candidate check shared with pre-commit validation. |
| `packages/sign-in-core/src/better-auth/machine-login-provider-context.ts` | **Edit** | Add `crypto`, `runAtomically`, `issuer`, `secret` to `MachineLoginProviderProps`. |
| `packages/sign-in-core/src/better-auth/machine-login-plugin.ts` | **Edit** | Wire `hooks.before` matcher for `context.path === '/oauth2/token'` delegating machine `refresh_token` grants to `handleAtomicMachineRefresh`. |
| `packages/sign-in-core/src/better-auth/provider-configuration.ts` | **Edit** | Pass `issuer` and `secret` to `createMachineLoginPlugin`; set `accessTokenExpiresIn` to `3600` (when `machineLogin` configured) + string `scopeExpirations` locking person/agent scopes to `accessTokenSeconds`. |
| `packages/sign-in-core/src/response-release/machine-device-response.ts` | **Edit** | Normalize `status >= 500` on `/api/auth/oauth2/token` to `503 { error: 'temporarily_unavailable' }` with numeric `retry-after` (default `'5'`). |
| `packages/sign-in-core/src/better-auth/sign-in-http-handler.ts` | **Edit** | Guard pre-classification lookup and uncaught errors during machine-token requests to return `503 { error: 'temporarily_unavailable' }` with `Retry-After: 5` instead of `503 sign-in-unavailable`. |
| `packages/sign-in-core/src/better-auth/machine-token-release.unit.test.ts` | **Edit** | Update deadline test to expect `503 temporarily_unavailable` (`Retry-After: 5`), add tests for bounded skew (`+2s` `decidedAt`, `+1s` `iat` → `200`), severe skew (`+10s` → `503`), missing state → `503`, claim mismatch → `503`. |
| `packages/sign-in-test-support/src/machine-refresh-resilience.host.e2e.test.ts` | **New** | Real host e2e proof suite running on both **workerd + D1** (`SIGN_IN_TEST_HOST=cloudflare`) and **Node + SQLite** (`SIGN_IN_TEST_HOST=node`) covering every verification oracle row below. |

---

## 5. Verification Oracle Table (workerd + D1 & Node + SQLite)

| ID | Scenario | Exact Input / Fault | Required Observable Outcome |
| --- | --- | --- | --- |
| **V1** | Bounded cross-isolate clock skew succeeds | Central returns `decidedAt = now + 2` (and `grantExpiresAt = decidedAt + 3600`); also unit-test `claims.iat = now + 1` in `releaseMachineTokenResponse`. | `200 OK`, valid EdDSA JWT, `expires_in` up to `3600`, refresh token rotated cleanly, zero `invalid_grant`. |
| **V2** | Severe clock skew or internal signing/storage/release-fence/classification fault fails safely | (a) Central returns `decidedAt = now + 10` (severe future skew) or `decidedAt = now - 61` (stale); (b) signing / D1 atomic batch fault; (c) release-fence mismatch / missing state / expired grant deadline; (d) D1 fault during pre-classification `readMachineEnrollmentClient` lookup in `sign-in-http-handler.ts`. | **`503`** with exact JSON `{"error":"temporarily_unavailable"}`, `Retry-After` numeric header (`5`), `Cache-Control: no-store`. **Never `400 invalid_grant` and never `503 sign-in-unavailable`**. Predecessor `oauthRefreshToken` remains **active (`revoked IS NULL`)** and `oauthClient.disabled = false`; subsequent healthy refresh with the same token succeeds `200`. |
| **V3** | Dropped-response retry past `30s` client timeout within `300s` replay window converges | Commit `RT_1 → RT_2`; discard response; re-send `RT_1` at `t + 35s` (past `30s` request timeout, ≤ `300s`) while Central still grants. | `200 OK` passing `releaseMachineTokenResponse`, returning the **exact committed successor `RT_2`** and a freshly signed valid JWT. Subsequent refresh with `RT_2` rotates cleanly to `RT_3`. |
| **V4** | Overlapping concurrent refreshes do not destroy enrollment family | Dispatch two concurrent `POST /api/auth/oauth2/token` requests with the same active `RT_1` (using a barrier / parallel `Promise.all` on real workerd + D1 and Node + SQLite). | **Both** return `200 OK` with the **same committed successor `RT_2`**. Exactly one active successor row (`revoked IS NULL`) exists in `oauthRefreshToken` (zero orphan rows). Subsequent refresh with `RT_2` succeeds `200`. |
| **V5a** | Genuine reuse outside `300s` retry window wipes family | Commit `RT_1 → RT_2`; advance controlled clock `+301s` (`> 300s`); re-send `RT_1`. | `400 {"error":"invalid_grant"}`. Entire refresh-token family for `(clientId, userId)` deleted from `oauthRefreshToken` (so `RT_2` is also refused with `400 invalid_grant`). |
| **V5b** | Replay of `RT_1` within `300s` AFTER `RT_2` was already rotated | Commit `RT_1 → RT_2`, then commit `RT_2 → RT_3`, then re-send `RT_1` within `300s`. | `400 {"error":"invalid_grant"}` and entire family wiped (`RT_3` refused). |
| **V5c** | Central revocation (`enrollmentNotActive` / `superseded` / `idleExpired`) — active and within replay window | Central returns `{ result: 'refuse', reason: { kind } }` (both on an active token and on a retry of `RT_1` within `300s`). | `400 {"error":"invalid_grant"}`, `oauthClient.disabled = true` (and family wiped on replay refusal), subsequent refresh returns `400 {"error":"invalid_client"}`. |
| **V6** | Machine TTL = 3600s while person & agent TTLs stay ≤ 300s | Initial `device_code` mint + `refresh_token` mint vs person/agent token issuance. | Machine `expires_in` = `3600` (or `grantExpiresAt - iat` when Central caps shorter); person & M2M agent tokens remain `<= 300`. |

---

## 6. Quality Gates

- No `any`, no unchecked casts, no lint suppressions, no real-time sleeps (use injected `platform.clock` and event barriers).
- Required repository checks:
  - `pnpm install --frozen-lockfile`
  - `pnpm build`
  - `pnpm check` (`fmt:check`, `lint`, `lint:types`, `typecheck`)
  - `pnpm test:unit`
  - `pnpm test:integration`
  - `pnpm test:e2e:host` (with both `SIGN_IN_TEST_HOST=cloudflare` and `SIGN_IN_TEST_HOST=node`)
