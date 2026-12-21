# Sign-in core

Portable sign-in rules and SQLite schema. Hosts supply a fresh Drizzle database factory, clock, UUIDv7 source, fixed atomic-batch runner and request limiter through the required capabilities.

Hosts also supply `log(SignInObservation)`. Closed records describe captcha refusals, request limits and unconfirmed organization setup or people changes. They carry bounded reasons and operation identities, with no provider message, token, address or arbitrary request text.

- `@agent-collaboration/sign-in-core` exports domain rules, contracts, schema and stores. Its import and declaration graphs exclude Node, Cloudflare, SQLite drivers and Better Auth.
- `@agent-collaboration/sign-in-core/better-auth` composes Better Auth 1.7.11 with its Drizzle adapter and translates store failures at the provider protocol boundary. Domain rules never import this subpath.

The schema lives in [sign-in-schema.ts](src/storage/sign-in-schema.ts), with generated migrations in [drizzle](drizzle). Better Auth's SQLite adapter serializes JSON once; JSON-bearing columns therefore store plain JSON text, decoded and validated at the store boundary.

Better Auth's organization plugin owns organizations, memberships and invitations. Only the configured, verified owner may create an organization and becomes its owner. Owner and member permissions come from the native access-control configuration. People changes record the authenticated actor's intent before the effect and its outcome afterward. An unwritable intent refuses the change; a lost outcome remains unconfirmed. A store read distinguishes an absent value from `store-unavailable`.

The owner page offers Google or GitHub sign-in and a click-only passkey button, plus native app enrollment with a QR code, manual setup key and one-time recovery codes. Later changes require a second factor confirmed within 15 minutes. Passkey registration, confirmation and sign-in require user verification. The button obtains a fresh Turnstile token for native `GET /api/auth/passkey/generate-authenticate-options`; native `POST /api/auth/passkey/verify-authentication` verifies the assertion and creates a confirmed session. Conditional store operations prevent factor removal from leaving no working factor. Person tokens copy the session's confirmation as `second_factor_at` and `second_factor_method`; minting another token does not refresh that confirmation. [K5/K6 contracts](contract-fixtures/person-identity) document the producer shapes and their proof limits.

The passkey proof routes are the [host cases](../sign-in-test-support/src/people-passkey-sign-in.host.e2e.test.ts) on both Node and workerd and the [real-Chrome V8 journey](../sign-in-test-support/src/sign-in-native-browser.host.e2e.test.ts). They use controlled provider and siteverify responses, injected clocks and Chrome's virtual authenticator. Physical authenticators, real provider identity, real Turnstile and staging remain unverified by these fixtures.

App setup and confirmation retain the validated pending CLI authorization through their forms and return links, including native session-cookie rotation. A person with several memberships chooses an organization by name through the native selection route before continuing; a fresh session with exactly one membership keeps its automatic selection. Raw organization list/get routes remain closed. The token contract admits both factor fields together or neither.

Better Auth's native Turnstile plugin protects social starts before their OAuth state is written. Its expected action and hostname are fixed by the issuer. The outer request limiter runs before public route dispatch, including the service's own pages; Better Auth separately counts its HTTP routes in memory. Hosts validate and normalize their trusted client address before either count. [The route policy](src/request-limits/request-limit-policy.ts) owns the limits. Rate-limited responses publish 429 with standard `Retry-After` headers and closed observations.

Deployment configuration requires an explicit `turnstile` profile. Use `{ kind: 'deployed', siteKey: '<public widget key>' }` on production issuers. The deployed profile refuses loopback issuers and siteverify overrides. Local loopback deployments can use `kind: 'local'` with a widget key and an optional loopback `siteVerifyURLOverride`. The captcha plugin derives its hostname allowlist from the issuer.

Staging may use `turnstile: { kind: 'disabled-for-staging' }` on `localhost`, `127.0.0.1` or `[::1]` over HTTP or HTTPS, HTTPS hosts with one or two labels before `.workers.dev` on the default port, or HTTPS hosts with exactly two labels before `.ts.net`. In this mode sign-in omits the widget and captcha plugins. Every other issuer refuses this profile at configuration load.

The surrounding packages are [web capabilities](../sign-in-platform-web), [Cloudflare host](../sign-in-host-cloudflare), [Node host](../sign-in-host-node), [owner CLI](../sign-in-owner-cli) and [test hosts and proof](../sign-in-test-support). Both hosts compose the same core and provider boundary over Drizzle, using D1 or a `better-sqlite3` file.

From the monorepo root, check generated migration stability with:

```sh
mise exec node@24.7.0 -- node packages/sign-in-test-support/node_modules/drizzle-kit/bin.cjs generate --config packages/sign-in-test-support/drizzle.config.mts
```

The configuration paths resolve from the repository root.

## Staging verification entry (Tier-1 staging only)

`POST /api/staging-verification/owner-session` lets a verification agent on Tier-1 staging get the configured owner a real native session without a browser. It is offered only when every lock holds:

- the configuration sets `stagingVerificationEntry: { kind: 'enabled' }` on a canonical origin. The allowed hosts are `localhost`, `127.0.0.1` and `[::1]` over HTTP or HTTPS in the core, HTTPS Worker hosts with one or two labels before `.workers.dev` on the default port, and HTTPS machines with exactly two labels before `.ts.net`. Use lowercase ASCII, omit default ports and the trailing slash, and give only the origin. The DNS labels cannot use the `xn--` prefix;
- the host has a separate per-run random secret of at least 32 visible ASCII characters with no comma. The Worker uses `STAGING_VERIFICATION_SECRET` and Node reads `stagingVerificationSecret` from its private secrets file. The entry requires a value distinct from the auth secret. A missing or malformed secret leaves a staging entry unoffered. Hosts refuse even an empty supplied staging secret on `getagentswitchboard.com`, `getagentswitchboard.dev` and their subdomains;
- the request arrives on the configured issuer's origin and names that same authority in `Host`, when present. Session issuance checks the configured issuer, request origin and endpoint path again before comparing the bearer or touching storage. Node accepts direct HTTP loopback and the [trusted Tailscale Serve route](../sign-in-host-node/README.md).

Otherwise the path is an ordinary unoffered route: the generic 404, counted as `other`. When offered, the outer limiter counts it in its own `staging-verification-entry` bucket on `SIGN_IN_ATTEMPTS` (10 per 60 s) before anything else. The request must be a non-browser `POST` with no `Upgrade`, `Origin`, `Sec-Fetch-*`, cookie or query, exactly one `Authorization: Bearer <secret>` (compared as SHA-256 digests, every byte), exactly `Content-Type: application/json` and the body `{}`. Repeated `Authorization` or `Content-Type` lines are refused on both hosts. Node's `fetch` adds `Sec-Fetch-Mode: cors` and is refused; use `curl` or `node:http`.

An admitted request finds or creates the verified owner person (through Better Auth's internal adapter, whose user gate admits this one extra creation), creates a native session and sets its cookie, and confirms only that session's second factor as `app` (`stampSessionWithoutEnrollment`: an owner with no factor stays never-enrolled). It answers `200 {userId, organizationId}` with `organizationId` the session's active organization (the owner's only membership) or `null`. Nothing else is provisioned: organizations come from the native `organization/create`, whose step-up the fresh confirmation satisfies and which provisions with central as usual. `organizationIds` gates only the tool-portal management binding, not person-link mints or machine approval.

## Central provisioning

After native organization creation, B2 signs a setup statement for that organization in the native server-only endpoint and sends one plain `POST /internal/organization-provisioning` with `{organizationId, organizationStatement}` through the host-owned link. Only HTTP 200 with the closed `{result:"provisioned"}` reply advances `fleetState` to `ready`. A refusal (403 mismatch, 409 stale, 422 invalid statement), a signing failure, an error, a malformed reply or a lost reply leaves `settingUp`. Nothing retries from a page read, a forwarded request or a background task.

The authenticated owner page shows setup state and offers **Try again** while pending. Its cookie-only endpoint re-reads the live session and membership permission before signing and sending again for the same organization ID; it answers 503 for an uncertain outcome and 409 for a refusal. Refused input sends no provisioning request. Central owns setup idempotency, stamp verification and its records; client or fixture tests alone do not establish them. The producer parser fixtures are pinned in `contract-fixtures/central-provisioning/`.

## Organization statements and renewal on use

The server-only `signOrganizationStatement` endpoint signs the closed `fleet-organization-stamp+jwt` profile with ML-DSA-65. It takes an organization ID and an optional predecessor digest (`replaces`). The issuer, dedicated `centralIdentityAudience` and 120-day lifetime (`organizationStatementLifetimeSeconds: 10368000`) come from protected configuration. The injected clock supplies the issue time. This does not change the lifetime of a person's access token. There is no public signing route.

Before a Fleet call, `prepareOrganizationFleetCall` checks the stamp and then delivers pending authorization revisions. It renews on use when 60 days or fewer remain or the signing key has changed. There is no renewal job. Setup and digest reads bypass this guard.

Sign-in stores the confirmed digest, expiry and key ID in server-written organization columns (`additionalFields`, `input: false`, migration `0004_organization_stamp_record`). It also keeps the statement awaiting an answer, the last renewal time, separate cumulative unanswered and refused try counts, and the last try's time and outcome. Both the digest and `replaces` use the SHA-512 of the exact compact statement bytes, encoded as 128 lowercase hexadecimal characters.

**When a call must wait.** An expired confirmed stamp blocks the call until renewal succeeds. Two failures also block the call even if the confirmed stamp has time left.

- An unparseable stored row, a legacy 64-hex confirmed digest or unreadable sent claims (including a legacy `replaces`) returns `unavailable` with `store-unavailable` and `row-unparseable`. The guard stops before signing or sending. It leaves the row and try counters untouched because no Central attempt occurred.
- A malformed Central digest reply, including a 64-hex digest, blocks a guarded seed, stale reconciliation or fresh setup readback. The guard conditionally records one `unanswered-malformed-reply` try. It keeps any sent bytes in doubt and never adopts the invalid digest. A failed fresh setup readback leaves the record empty and reports `central-empty`.

**Seeding and retrying.** Central can answer `provisioned` for a statement it already held. Initial setup therefore reads the verified facts back from Central. If that best-effort read fails, the record stays empty until first use. On a guarded seed, an unavailable link records `unanswered-seed-unavailable` and a deadline records `unanswered-timeout`. Those two cases can proceed unseeded, subject to the revision guard. Central still enforces stamp validity.

Only one statement may be in doubt. All instances use conditional writes to claim an empty sent slot and settle only the same statement. A swap or identical replay confirms it. An unanswered send keeps those exact bytes for retry. A stale refusal triggers a digest read to reconcile with Central. Other refusals count a refused try and clear the sent slot. An expired sent statement is never resent or replaced. An ordinary missed renewal can still use an unexpired confirmed stamp if the guard checks above pass.

**Recovering an empty Central store.** Only an explicit `none` on a seed, reconciliation or recovery probe permits fresh setup without a predecessor. The guard conditionally forgets the old stamp, resets the organization's revision acknowledgements to zero, provisions a fresh statement and seeds from Central's digest. The call waits for successful recovery and delivery of current revisions.

A current stamp normally needs no digest read. After an admin call or revision push receives Central's own 503, the guard probes once if time remains. A current stamp, malformed reply, failed probe or timeout leaves the original answer unchanged. A transport failure on the original call triggers no probe. Successful recovery permits one retry.

One deadline (`organizationStampRenewalDeadlineMilliseconds`, default 5 seconds, on the platform's injected `deadlines`) bounds the guard and retry. The original Fleet call runs without that deadline. Central operations in the guard receive an abort signal and race the deadline so a transport that ignores the signal cannot hang the guard. The server-only `reSignOrganizationsForKeyChange` endpoint uses the same renewal rules for every ready organization and reports any that did not reach the current key.

## Authorization revisions

Two retained fence tables (migration `0003_authorization_revisions`) record what central must refuse: `organization_authorization_revisions` (one row per organization, keyed by its ID: revision, `active`/`stopped`/`deleted`, and the permission policy digest) and `person_organization_authorization_revisions` (one row per organization and person, with its own UUIDv7, kept across removal and rejoin). Each row also holds the acknowledged revision central has confirmed; `revision > acknowledged_revision` means a push is pending.

The provider's database adapter is Better Auth's stock Drizzle adapter with every `member`, `organization` and `session` write that moves a fence routed through one fixed batch (`authorizationFencedAdapter`), so the native row and its fences commit or roll back together. Affected rows are selected inside the batch. A required fence that is missing aborts the batch rather than being recreated at revision 1. Session deletion, including the release fence's own cleanup, bumps every retained pair of that person; deleting an unbound person makes its retained pairs inactive. Native sign-out answers 200 even when its session deletion was refused, so its status is not evidence that a revoke committed.

The policy digest is the SHA-512 of the RFC 8785 serialization of the role → Fleet permission map derived from the native roles (`fleetPermissionPolicy`). It is pinned as a constant; a unit test recomputes it, so a changed mapping can't keep the old digest.

**Undeployed: existing-row backfill.** `backfillAuthorizationRevisions` gives organizations and memberships that predate the tables their fences, insert-or-ignore with injected UUIDv7s, so reruns and concurrent runs converge. The Node host runs it at startup and the Cloudflare host as a deploy step, and both log `authorization-backfill-complete` or `authorization-backfill-unavailable`. There is no cron (owner, 12 Nov): a fenced write whose batch fails backfills its own organizations and retries once, but only organizations with no organization fence and no person pair, which predate the tables. A partial state means a retained row was lost, and r3 never resets one, so that still fails closed, as does a failed backfill. The owner decides whether to adopt it; the revision tables are not deployed to staging until then.

## Person-fleet tokens

Configuration requires `centralAdminAudience`, central's admin audience; it must differ from the management and stamp audiences. The provider seeds a resource for it that requires DPoP-bound tokens and the `fleet:admin` scope. A client must be linked to that resource to obtain one. The owner bootstrap creates the two production clients that are: the admin page's (`adminPageClientId`, native, PKCE, `fleet:admin`) and the fleet CLI's (`ownerFleetCliClientId`, native, PKCE, `authorization_code` + `refresh_token`, `fleet:admin offline_access`). The management CLI client is unchanged. The release fence lets a refresh credential out only beside a key-bound person-fleet token issued to the fleet CLI. A person issuance without a session, which is what the native device grant produces, is refused with `invalid_grant`. A bootstrap that finds a different client under either ID refuses and changes nothing.

For that audience the existing access-token contributor issues the closed `person-fleet` profile (r3 section 4). The issuer samples S from its injected clock **before** dispatching one joined read: the live session, its verified person, the membership in the session's active organization, the retained person/organization fence and the organization fence. A pure decision (`decidePersonFleetIssuance`) then refuses any of these:

- no session;
- a session that ends at or before S;
- no active organization, no membership, or a missing or inactive pair;
- a missing or non-active organization fence;
- a policy digest other than the one this process loaded;
- an unknown role.

Otherwise it adds `token_profile`, `organization_id`, `authorization_subject_id`, both revisions, the policy digest, the sorted Fleet permissions, `session_expires_at_ms`, `authorization_snapshot_at_ms` (S) and `authorization_snapshot_valid_until_ms` (S + the access-token lifetime, at most 300 000 ms), plus the session's original factor facts. Native `iat`, `exp` and `cnf` remain Better Auth's.

The release fence re-reads the signed token under the closed profile and refuses it without `cnf.jkt`, with a malformed or over-long window, or once `now` reaches the snapshot deadline, the signed session deadline or native expiry (equality is expired). It then rechecks the session and membership live. Because native `iat` is sampled before S, native expiry never falls after the snapshot deadline at issuance; central enforces all three bounds again at its applying transaction.

## Delivering revisions to central

A fence row is pending while `revision > acknowledged_revision`. `drainAuthorizationRevisions` pushes each pending row's current version over the private link (`POST /internal/organization-authorization-revisions`; shapes in `contract-fixtures/central-authorization-revisions/`), organizations before persons:

- Only central's 200 `{acknowledgedRevision}` is recorded, and only if it is newer than the stored ACK and not above the current revision. A later local change therefore stays pending.
- A 412 means central lacks the organization floor. The organization's current version is then resent (without lowering its ACK) and the person retried once.
- Any other outcome leaves the row pending and retries it after 60 s.

Drains run after any request that committed a fence change (`deferAfterResponse`: `waitUntil` on Workers, owned work on Node). No timer or cron runs them (owner, 12 Nov). Each organization's guard run, before any sign-in to Fleet call, delivers that organization's unacknowledged rows (its fence, then its person pairs) whatever their retry wait, inside the same deadline as the stamp step. It reads them 100 at a time and keeps reading until a read finds none pending, so a row that advanced while its older acknowledgement was recorded is pushed again at its new revision. A row still unacknowledged, or a deadline before that empty read, keeps the call back with the existing unavailable answer. The after-response drain runs that guard once per organization with rows past their retry time, so a lost hint is delivered by the organization's next Fleet call.

`readSynchronization` answers a conservative current question for three scopes (`personInOrganization`, `personEverywhere`, `organization`): `synced` only when every fence in the scope has an ACK at or above its current revision, otherwise `pending`. It is not a per-change receipt, and no route exposes it yet; the people page that offers removal will.

## Organization admin page

`GET /organization-admin` serves the owner's page for B2's admin commands: create a workspace, look one up, and read the organization's change records. A signed-out browser is sent to `/sign-in`; a person with no current organization to `/owner-ready`. The page is a same-origin island that holds no token or key (owner decision, 8 Nov). Sign-in serves no admin routes of its own.

The island calls central over the person link, which it dials at central directly; sign-in serves no WebSocket. For each link it POSTs sign-in's same-origin `/api/fleet/organizations/{organization}/ws/web-token` (`browser-person-link.ts`), so the session cookie and the page's Origin go to sign-in and nowhere else. Sign-in answers `{ token, url }`, a 60-second single-use token and central's own `/ws/web` URL, and the island opens `new WebSocket(url, ['switchboard.v1', 'bearer.' + token])`: no query, and no cookie reaches central. A link that does not open is reported on one more mint (`previousAttempt: 'not-opened'`) and dialled once more; nothing else retries. Each admin action is a typed person-link call on that link (`person-link-calls.ts`).

On `secondFactorRequired` the island runs the existing app-code or recovery-code confirmation, opens a new link (whose token carries the renewed factor) and retries that call once. A cancelled or failed confirmation sends nothing.

