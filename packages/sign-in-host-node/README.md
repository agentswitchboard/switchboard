# Node sign-in host

Runs the existing sign-in core and Better Auth boundary on Node 24 with an HTTP listener and a `better-sqlite3` file. The host applies the core's checked-in Drizzle migrations before serving. Each store read opens a fresh Drizzle view; fixed statement groups run in an immediate SQLite transaction.

## Run the Tokio pair on one Mac

Run the Node host and Central under the same macOS login. Tailscale Serve terminates TLS for both loopback listeners. People get a link token from Sign-in and dial Central directly.

```text
Browser / owner CLI ── HTTPS :443 ── Tailscale Serve ──► Sign-in :9200
Browser / owner CLI ── WSS :8443 ──── Tailscale Serve ──► Central :9300 (/ws/web or /ws/cli)
Router ─────────────── HTTPS/WSS :8443 ─ Tailscale Serve ► Central :9300 (/link)
Sign-in ────────────── private Unix socket ────────────► Central <root>/signin.sock
Central ────────────── HTTPS :443 ── Tailscale Serve ──► Sign-in :9200 (/api/auth/jwks)
```

Use a logged-in macOS account with Node 24, a `codex-router` binary that supports `central serve`, and the `tailscale` CLI on PATH. Connect the Mac to the tailnet and enable HTTPS certificates. From the repository root, install and build the Node host:

```sh
pnpm install --frozen-lockfile
pnpm --filter '@agent-collaboration/sign-in-host-node...' build
pair=./packages/sign-in-host-node/dist/cli/switchboard-pair.js
```

Copy the [pair example](examples/pair.jsonc) to a private working directory. Fill in the Central binary path, owner email, OAuth client IDs, and Turnstile site key. By default the command reads the Mac's Tailscale DNS name and writes to `~/.switchboard-pair/<name>`. Choose a fresh root on the first run and keep it short enough for a Unix socket.

```sh
"$pair" init --config /absolute/path/to/pair.jsonc
# Fill the empty fields in ~/.switchboard-pair/<name>/config/sign-in.secrets.json.
# Keep its generated auth secret and mode 0600.
"$pair" start --config /absolute/path/to/pair.jsonc
"$pair" status --config /absolute/path/to/pair.jsonc
"$pair" health --config /absolute/path/to/pair.jsonc
"$pair" stop --config /absolute/path/to/pair.jsonc
```

Each local verb defaults to `pair.jsonc` in the current directory. Repeating `init` leaves the files as they are. Stop the pair before editing its settings, then use `init --rewrite` to update derived configs while preserving IDs and secrets. `start` uses two LaunchAgents and tailscale serve. `start --foreground` keeps both child processes attached and stops them on Ctrl-C or SIGTERM. Add `--no-serve` for loopback-only startup. `stop` leaves the pair's files in place.

To change `centralBinary` or `nodeBinary`, stop the pair using the old settings. Delete its two plists, `~/Library/LaunchAgents/dev.switchboard.pair.<name>.central.plist` and `~/Library/LaunchAgents/dev.switchboard.pair.<name>.signin.plist`. Update the binary paths and run `start` to recreate the plists.

`status --json` reports the jobs, listener PIDs, HTTPS mappings, RP ID pin and config digests. `health --json` reports each HTTPS probe and the local pin comparison. To check another Mac, use `health --machine <full DNS name>` with `--https-sign-in` and `--https-central` if it uses custom ports. Remote health probes the public routes with a synthetic organization UUID and omits the local pin check.

The [Sign-in settings](examples/sign-in-host-node.jsonc), [secrets example](examples/sign-in-host-node.secrets.example.json), [Central settings](examples/central-serve.jsonc), and [LaunchAgent templates](examples/launchd/) show the generated configuration boundaries.

| Sign-in setting | Central `signIn` setting | Value on one Mac |
| --- | --- | --- |
| `configuration.issuer` | `issuer`, `allowedWebOrigin` | `https://<machine>.<tailnet>.ts.net` |
| `configuration.centralPublicOrigin` | `publicOrigin` | `https://<machine>.<tailnet>.ts.net:8443` |
| `configuration.centralWebSocketOrigin` | | `wss://<machine>.<tailnet>.ts.net:8443` |
| `configuration.centralIdentityAudience`, `configuration.centralAdminAudience` | `audience`, `adminAudience` | Distinct values, matched exactly across the pair |
| `configuration.centralWebLinkAudience`, `configuration.centralCliLinkAudience` | `webLinkAudience`, `cliLinkAudience` | Distinct values, matched exactly across the pair |
| `configuration.machineLogin.machineAudience` | `machineAudience` | Match exactly |
| `configuration.machineLogin.linkUrlTemplate` | | `<publicOrigin>/v1/organizations/{organization_id}/link` |
| | `jwksUrl` | `<issuer>/api/auth/jwks` |
| `centralSocketPath` | Top-level `root` | `<root>/signin.sock` |

Set the Google and GitHub OAuth redirect URIs to `<issuer>/api/auth/callback/google` and `<issuer>/api/auth/callback/github`. Use the sign-in port in the issuer if it differs from 443. Configure a deployed Turnstile widget for the same hostname and place its secret in the private file.

The first start pins the issuer hostname in `stateDirectory/passkey-relying-party-id`. Reuse the same machine and tailnet name on later starts. Delete the pin file only when deliberately changing the hostname and re-registering passkeys. Every passkey registered under the previous RP ID will be stranded.

Central fetches JWKS through the Sign-in HTTPS issuer so Tailscale Serve supplies the client address in `X-Forwarded-For`. With trusted-proxy mode enabled, a caller on loopback needs that header. Keep the listener on loopback, with local access limited to the users and processes you trust to supply it. [Tailscale Serve source](https://github.com/tailscale/tailscale/blob/main/ipn/ipnlocal/serve.go#L1172-L1180)

The direct `sign-in-host-node serve --config <path>` runner reports the bound address on stdout. Startup failures return one JSON diagnostic to stderr with an error kind and field paths. Configuration refusals exit `2`. Database and listener failures exit `1`. `SIGTERM` or `SIGINT` closes the host and exits `0` after a clean shutdown.

`startNodeSignInHost({ settings })` validates the settings and returns `started` with the listener address, internal management capability and `close()`, or an `unavailable` result. Settings require `centralSocketPath`, an absolute path to central’s Unix socket in the deployment-owned private directory (0700). The link opens no TCP connection; a logical request URL never chooses its destination. Central must be running on the same machine.

The listener serves no WebSocket. It upgrades no request, so a request that asks to upgrade reaches the shared handler as an ordinary request and gets its HTTP answer. A person's browser or owner CLI posts to `/api/fleet/organizations/{organization}/ws/web-token` or `/ws/cli-token`; the handler runs the organization's Fleet-call guard over central's socket and answers a 60-second person-link token with central's own `/ws/web` or `/ws/cli` URL, which the client dials directly.

The listener bounds every request body before the shared handler, and so before rate admission and every route check: a GET or HEAD body is discarded unread, a person-link mint body is held to 1 KiB and any other body to 1 MiB. A body declared or streamed past its limit is answered `413 {"error":"request-too-large"}` (`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`) and the connection is closed; the handler never sees it.

Settings contain `stateDirectory`, listener `hostname` and `port`, the core sign-in configuration (including its Turnstile profile), provider credentials, the auth secret and optional `turnstileSecretKey`. Supply credentials through the deployment's secret-loading process. Missing Turnstile credentials keep protected sign-in starts closed in `local` and `deployed` modes. For `configuration.turnstile: { kind: 'disabled-for-staging' }`, omit `turnstileSecretKey` from the secrets file. The host refuses a key alongside that profile at load. `stateDirectory/sign-in.sqlite` contains durable sign-in state.

When enabling machine login, set `configuration.machineLogin.linkUrlTemplate` to `<centralPublicOrigin>/v1/organizations/{organization_id}/link`. Use Central's HTTPS public origin and keep the literal organization placeholder. `GET /.well-known/fleet-login` publishes this configured template as `link_url`.

The default client-address policy is `{ kind: 'socket-peer' }`. Incoming `x-sign-in-client-address` is always replaced. An explicitly configured `{ kind: 'trusted-proxy', peers, header }` accepts that header only from a listed socket peer and walks its addresses from right to left while the hops are trusted. Malformed trusted-proxy addresses are refused. The core and Better Auth use only the resulting internal header, with IPv6 addresses sharing a /64 budget.

The staging verification entry accepts direct loopback HTTP or HTTPS through the loopback TCP proxy used by Tailscale Serve. For a tailnet issuer, enable the entry explicitly, supply a separate per-run `stagingVerificationSecret` in the private secrets file, and use `trusted-proxy` with `header: 'x-forwarded-for'` and the immediate loopback proxy address in `peers`. Both ends of the listener socket must be loopback. Serve must send one valid client IP and one each of `Host`, `X-Forwarded-Host` and `X-Forwarded-Proto`. Both host fields must equal the configured tailnet authority, including any custom port, and the protocol must be `https`. The loopback listener trusts the local users and processes able to connect as the listed proxy peer.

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
