# Cloudflare sign-in host

Composes the portable [sign-in core](../sign-in-core) with Worker HTTP/RPC entrypoints and Drizzle D1 storage. The default export serves HTTP; the named `AgentClientManagement` entrypoint serves trusted service bindings.

`signInWorkerConfiguration` reads deployment configuration and provider secrets from the generated `AuthWorkerEnv` bindings. Each database-factory call opens a fresh `first-primary` D1 session. Fixed atomic groups use D1's batch operation.

The deployment also requires the `CENTRAL` service binding to the private central Worker. Organization provisioning uses only that binding; there is no central public URL or service credential. The central Worker must have no internet route, custom domain or workers.dev endpoint.

The Worker serves no WebSocket and has no binding to central's public link. A person's browser or owner CLI posts to sign-in's `/api/fleet/organizations/{organization}/ws/web-token` or `/ws/cli-token`, which mints a 60-second person-link token after the organization's Fleet-call guard, and then dials central's own `/v1/organizations/{organization}/ws/web` or `/ws/cli` with it. An enrolled machine dials central's `/v1/organizations/{organization}/link` itself. Private Fleet HTTP calls go through `CENTRAL`.

Use [wrangler.example.jsonc](wrangler.example.jsonc) as the Wrangler 4 deployment template (`staging` and `production` environments, Worker observability logs enabled). Private `wrangler.jsonc` files live in the private ops repo and never in `switchboard-public`; root `.gitignore` blocks accidental local `wrangler.jsonc`, `wrangler.toml`, and `.dev.vars.*` copies while keeping `wrangler.example.jsonc` tracked. All four secrets (`TURNSTILE_SECRET_KEY`, `AUTH_SECRET`, `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_SECRET`) are declared in `secrets.required` and supplied via `wrangler secret put` (never in plaintext `vars`). The entrypoint is the built `dist/index.js`; its migrations directory points to the core's checked-in generated migrations.

## Tracing

Sign-in adds custom spans for Worker setup, organization admin, and person-link minting. These spans use fixed names and route templates, with an allowlisted HTTP method on the setup span. The Worker continues to serve requests when the tracing API is unavailable.

For local inspection with synthetic requests, run `wrangler dev` and open `/cdn-cgi/local/explorer` on the local server. The Traces view shows Worker invocations and their child spans. See [Cloudflare Local Explorer](https://developers.cloudflare.com/workers/local-development/local-explorer/#traces).

The example sets `observability.traces` to sample every request and persist traces in Cloudflare. Cloudflare instruments fetches, D1 operations, and Service Binding calls such as `CENTRAL`. `observability.traces.destinations` can export traces to an external OTLP destination. Cloudflare's automatic spans can include full request URLs and raw paths, which may contain OAuth callback query parameters or identifiers. The route scrubbing described above applies to the custom Sign-in spans. See [Cloudflare span attributes](https://developers.cloudflare.com/workers/observability/traces/spans-and-attributes/) and [OpenTelemetry export](https://developers.cloudflare.com/workers/observability/opentelemetry-export/).

Production keeps `workers_dev` and `preview_urls` off and omits both `stagingVerificationEntry` and `STAGING_VERIFICATION_SECRET`. Worker configuration refuses any supplied staging secret on `getagentswitchboard.com`, `getagentswitchboard.dev` and their subdomains, even when the entry is omitted.

The `SIGN_IN_CONFIGURATION` JSON includes the public Turnstile site key in its `turnstile` object (`kind: 'deployed'` for a private-stack or production hostname). A missing `TURNSTILE_SECRET_KEY` leaves the captcha plugins registered and fails protected starts closed. Local proof uses only Cloudflare's published dummy keys and a loopback siteverify stand-in.

When enabling machine login, set `machineLogin.linkUrlTemplate` in that JSON to central's own `https://<central host>/v1/organizations/{organization_id}/link`. Keep the literal organization placeholder. `GET /.well-known/fleet-login` publishes this configured template as `link_url`.

Before dispatch, this host removes incoming `x-sign-in-client-address` and sets it from `cf-connecting-ip`. The core and Better Auth use that address, with IPv6 addresses sharing a /64 budget. Better Auth also uses it for the captcha request's `remoteip`.

The deployment requires the three rate-limit bindings from the template: `SIGN_IN_ATTEMPTS` (10 requests per 60 seconds), `AUTH_REQUESTS` (300 per 60 seconds) and `PERSON_LINK_TOKENS` (30 per 60 seconds, shared by both person-link mints). The core keys each count by route class and address before dispatch, including its own pages. Better Auth applies its separate memory limits to requests through its HTTP router. The [route policy](../sign-in-core/src/request-limits/request-limit-policy.ts) owns the classes and defaults. Limited requests return 429 with `Retry-After`; an unavailable binding returns 503. Closed captcha and request-limit observations go to the host's JSON log.

The configuration also requires `centralIdentityAudience`, a distinct `centralAdminAudience`, `centralWebLinkAudience` and `centralCliLinkAudience` (exactly central's `CENTRAL_WEB_LINK_AUDIENCE` and `CENTRAL_CLI_LINK_AUDIENCE`), `centralWebSocketOrigin` (`wss://<central host>`, the only origin the person-link pages' CSP lets them connect to), `centralPublicOrigin` (exactly central's `CENTRAL_PUBLIC_ORIGIN`), `adminPageClientId`, `ownerFleetCliClientId` (all three system client IDs distinct) and `organizationStatementLifetimeSeconds: 10368000` (120 days). The Worker has no `scheduled` handler and the template no cron triggers (owner, 12 Nov). Each Fleet call renews its organization's stamp and delivers its pending authorization revisions first, and a request that commits a fence change also drains through `waitUntil` (see sign-in-core's README). Native server-only dispatch supplies the signing context; expiry and signing-key selection use the core's injected clock. No public HTTP renewal route is added. Renewal reads and replacements go through the `CENTRAL` service binding; recording-peer proof is not hosted cron or central-storage proof.

Build from the monorepo root, then apply the migrations before serving a local Worker:

```sh
mise exec node@24.7.0 -- pnpm build
mise exec node@24.7.0 -- pnpm --filter @agent-collaboration/sign-in-host-cloudflare exec wrangler d1 migrations apply DB --local --config wrangler.example.jsonc
```

Wrangler owns migration application on D1. The initial migration initializes a fresh database. Generated binding declarations are checked by the package's `types:check` script.

Repeatable deploys run from the monorepo root against a private `wrangler.jsonc` outside this repository, and standalone read-only post-deploy smoke runs against any deployed origin:

```sh
pnpm exec tsx scripts/deploy-cloudflare-sign-in.ts \
  --config /private/ops/wrangler.jsonc \
  --env staging \
  --smoke-origin https://auth.staging.example.invalid

pnpm verify:sign-in:deployed --origin https://auth.staging.example.invalid
```

**Command-line login adoption.** After migration 0009, an isolate serves dynamic requests, ends sessions and changes memberships only once older command-line refresh tokens have had their one-time adoption (see sign-in-core's README). A cached static page asset can still be returned first. While adoption fails, or the Worker cannot start its handler, a configured command line's or machine's token refresh or device poll gets the OAuth answer it retries on, `503 temporarily_unavailable` with `Retry-After: 5`, and any other dynamic request gets `503 sign-in-unavailable`. The `AuthBff` calls `revokeSession` and `executeOrganizationAction` answer `unavailable` while adoption fails. The next request tries again. `backfillPersonCliLogins()` on the `AgentClientManagement` entrypoint runs the same one-time adoption ahead of traffic. It has no HTTP route, and later runs never decide again about a token an earlier run skipped. During a rolling deploy the previous version can still write a refresh token after this Worker's own adoption ran; it is adopted by the next isolate, by the next session deletion before that deletes anything, or by its own first command-line refresh.

**Undeployed, owner decision pending: authorization-revision backfill.** Right after each deploy of the sign-in Worker, call `backfillAuthorizationRevisions()` once on the `AgentClientManagement` entrypoint through its service binding. It has no HTTP route. It gives organizations and memberships that predate the revision tables their fences, and a second call adds nothing. There is no cron: a fenced write on rows that predate the tables backfills their organization and retries once (see sign-in-core's README).
