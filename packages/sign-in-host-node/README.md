# Node sign-in host

Runs the existing sign-in core and Better Auth boundary on Node 24 with an HTTP listener and a `better-sqlite3` file. The host applies the core's checked-in Drizzle migrations before serving. Each store read opens a fresh Drizzle view; fixed statement groups run in an immediate SQLite transaction.

## Run the Tokio pair on one Mac

Run the Node host and Central under the same macOS login. Tailscale Serve terminates TLS for both loopback listeners. People get a link token from Sign-in and dial Central directly.

```text
Browser / owner CLI ── HTTPS :443 ── Tailscale Serve ──► Sign-in :9200
Browser / owner CLI ── WSS :8443 ──── Tailscale Serve ──► Central :9300 (/ws/web or /ws/cli)
Router ─────────────── HTTPS/WSS :8443 ─ Tailscale Serve ► Central :9300 (/link)
Sign-in ────────────── private Unix socket ────────────► Central <root>/signin.sock
Central ────────────── loopback HTTP ──────────────────► Sign-in :9200 (/api/auth/jwks)
```

Copy the [Sign-in settings](examples/sign-in-host-node.jsonc), [secrets example](examples/sign-in-host-node.secrets.example.json), and [Central settings](examples/central-serve.jsonc). Replace the sample hostnames, IDs, client values, and absolute paths. Keep the filled secrets JSON outside the repository, owned by the service user, with mode `0600`. Create Central's state directory under that same user with mode `0700`. Use a short path that fits macOS's Unix socket address limit. Sign-in checks the directory before opening its database. Central can create the socket after Sign-in starts.

| Sign-in setting | Central `signIn` setting | Value on one Mac |
| --- | --- | --- |
| `configuration.issuer` | `issuer`, `allowedWebOrigin` | `https://<machine>.<tailnet>.ts.net` |
| `configuration.centralPublicOrigin` | `publicOrigin` | `https://<machine>.<tailnet>.ts.net:8443` |
| `configuration.centralWebSocketOrigin` | | `wss://<machine>.<tailnet>.ts.net:8443` |
| `configuration.centralIdentityAudience`, `configuration.centralAdminAudience` | `audience`, `adminAudience` | Distinct values, matched exactly across the pair |
| `configuration.centralWebLinkAudience`, `configuration.centralCliLinkAudience` | `webLinkAudience`, `cliLinkAudience` | Distinct values, matched exactly across the pair |
| `configuration.machineLogin.machineAudience` | `machineAudience` | Match exactly |
| `configuration.machineLogin.linkUrlTemplate` | | `<publicOrigin>/v1/organizations/{organization_id}/link` |
| | `jwksUrl` | `http://127.0.0.1:9200/api/auth/jwks` |
| `centralSocketPath` | Top-level `root` | `<root>/signin.sock` |

Set the Google and GitHub OAuth redirect URIs to `https://<machine>.<tailnet>.ts.net/api/auth/callback/google` and `https://<machine>.<tailnet>.ts.net/api/auth/callback/github`. Configure a deployed Turnstile widget for the same hostname and place its secret in the private file.

The first start pins the issuer hostname in `stateDirectory/passkey-relying-party-id`. Reuse the same machine and tailnet name on later starts. Delete the pin file only when deliberately changing the hostname and re-registering passkeys. Every passkey registered under the previous RP ID will be stranded.

Start the services with `codex-router central serve --config /absolute/path/to/central-serve.jsonc` and `sign-in-host-node serve --config /absolute/path/to/sign-in-host-node.jsonc`. The Sign-in runner reports the bound address on stdout. Startup failures return one JSON diagnostic to stderr with an error kind and field paths. Configuration refusals exit `2`. Database and listener failures exit `1`. `SIGTERM` or `SIGINT` closes the host and exits `0` after a clean shutdown.

For supervision, use the two [LaunchAgent templates](examples/launchd/) as the same login user. Replace the binary, config and log paths with absolute paths, create both log directories under `~/Library/Logs/`, and install the templates under that user's `~/Library/LaunchAgents/`. Keep credentials in the secrets file.

Publish the loopback listeners to the tailnet:

```sh
tailscale serve --bg --https=443 http://127.0.0.1:9200
tailscale serve --bg --https=8443 http://127.0.0.1:9300
```

Configure Sign-in with `clientAddress: { kind: 'trusted-proxy', peers: ['127.0.0.1', '::1'], header: 'x-forwarded-for' }`. Tailscale Serve sets `X-Forwarded-For` to the tailnet source address. Keep the listener on loopback, with local access limited to the users and processes you trust to supply that header. [Tailscale Serve source](https://github.com/tailscale/tailscale/blob/main/ipn/ipnlocal/serve.go#L1172-L1180)

`startNodeSignInHost({ settings })` validates the settings and returns `started` with the listener address, internal management capability and `close()`, or an `unavailable` result. Settings require `centralSocketPath`, an absolute path to central’s Unix socket in the deployment-owned private directory (0700). The link opens no TCP connection; a logical request URL never chooses its destination. Central must be running on the same machine.

The listener serves no WebSocket. It upgrades no request, so a request that asks to upgrade reaches the shared handler as an ordinary request and gets its HTTP answer. A person's browser or owner CLI posts to `/api/fleet/organizations/{organization}/ws/web-token` or `/ws/cli-token`; the handler runs the organization's Fleet-call guard over central's socket and answers a 60-second person-link token with central's own `/ws/web` or `/ws/cli` URL, which the client dials directly.

The listener bounds every request body before the shared handler, and so before rate admission and every route check: a GET or HEAD body is discarded unread, a person-link mint body is held to 1 KiB and any other body to 1 MiB. A body declared or streamed past its limit is answered `413 {"error":"request-too-large"}` (`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`) and the connection is closed; the handler never sees it.

Settings contain `stateDirectory`, listener `hostname` and `port`, the core sign-in configuration (including its Turnstile profile), provider credentials, the auth secret and optional `turnstileSecretKey`. Supply credentials through the deployment's secret-loading process. Missing Turnstile credentials keep protected sign-in starts closed in `local` and `deployed` modes. For `configuration.turnstile: { kind: 'disabled-for-staging' }`, omit `turnstileSecretKey` from the secrets file. The host refuses a key alongside that profile at load. `stateDirectory/sign-in.sqlite` contains durable sign-in state.

When enabling machine login, set `configuration.machineLogin.linkUrlTemplate` to `<centralPublicOrigin>/v1/organizations/{organization_id}/link`. Use Central's HTTPS public origin and keep the literal organization placeholder. `GET /.well-known/fleet-login` publishes this configured template as `link_url`.

The default client-address policy is `{ kind: 'socket-peer' }`. Incoming `x-sign-in-client-address` is always replaced. An explicitly configured `{ kind: 'trusted-proxy', peers, header }` accepts that header only from a listed socket peer and walks its addresses from right to left while the hops are trusted. Malformed trusted-proxy addresses are refused. The core and Better Auth use only the resulting internal header, with IPv6 addresses sharing a /64 budget.

The host keeps fixed request windows per route class and address, including requests for the core's own pages. A window starts at the first request and expires without moving on later requests. Better Auth separately counts its HTTP routes in memory, with limiting enabled in development and production. The [route policy](../sign-in-core/src/request-limits/request-limit-policy.ts) owns the limits. A limited request returns 429 with `Retry-After`. The counters are process state and add no sign-in database table.

The core configuration also requires `centralIdentityAudience`, a distinct `centralAdminAudience`, `centralWebLinkAudience` and `centralCliLinkAudience` (exactly central's web and CLI link audiences), `centralWebSocketOrigin` (`wss://<central host>`, where clients dial central's person links), `centralPublicOrigin` (exactly central's `CENTRAL_PUBLIC_ORIGIN`), `adminPageClientId`, `ownerFleetCliClientId` (all three system client IDs distinct) and `organizationStatementLifetimeSeconds: 10368000` (120 days). The host starts no timer (owner, 9 and 12 Nov). Each Fleet call renews its organization's stamp and delivers its pending authorization revisions first (see sign-in-core's README); requests that commit a fence change also hint a drain, and `close()` waits for it before closing the database. Startup still runs the authorization-revision backfill.

Host records and the core's closed observations, including captcha refusals and request limits, go to stderr as JSON. With `OTEL_EXPORTER_OTLP_ENDPOINT` or the `otlpEndpoint` setting, LogTape also exports logs through `@logtape/otel`. Request values, URLs and credentials are absent from host records. These records alone do not establish SO13.

`createNodeSignInConfiguration`, `openNodeSignInDatabase` and `startNodeSignInListener` expose the host's composition boundaries for embedding. The management capability is an in-process API. The production listener exposes no management RPC endpoint or proof controls. Test-only Worker-to-Node forwarding belongs to `sign-in-test-support` and is not a deployment protocol.

Build and run the focused checks from the repository root:

```sh
mise exec node@24.7.0 -- pnpm --filter @agent-collaboration/sign-in-host-node build
mise exec node@24.7.0 -- pnpm exec vitest run --project unit packages/sign-in-host-node
mise exec node@24.7.0 -- pnpm exec vitest run --project integration packages/sign-in-host-node
```
