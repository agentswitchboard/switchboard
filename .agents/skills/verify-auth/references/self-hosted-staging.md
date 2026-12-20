# Self-hosted loopback staging (Tier 3)

Expected result: one command starts an isolated local loopback stack joining `tool-host-node portal`, `codex-router central serve`, `sign-in-host-node serve` (and optionally `composer-proxy-node serve`), checks private `0600` Unix sockets, discovery and JWKS endpoints, synthetic owner enrollment and organization creation against live Central, unauthenticated link refusals, five authenticated headless Chromium routes, and clean `SIGTERM` shutdown with zero leftover sockets.

Governing references: [self-hosted loopback staging](../../../../RELEASE.md#self-hosted-loopback-staging) and [automations](../../../../AUTOMATIONS.md).

## Prerequisites

- Node 24+ (pinned `.node-version` 24.7.0) and the pnpm version in `package.json`.
- Workspace dependencies installed (`pnpm install --frozen-lockfile`) and packages built (`pnpm build`).
- Playwright Chromium installed for headless browser checks.
- A compatible local executable `codex-router` binary supporting `central serve --config <file>`.

## Command and flags

Run from the repository root:

```sh
pnpm verify:self-hosted:staging --central-bin <path> [--composer]
```

Driver script: `scripts/verify-auth/self-hosted-staging-gate.ts`.

| Option | Purpose |
| --- | --- |
| `--central-bin <path>` | Path to an executable `codex-router` binary (defaults to `SIGN_IN_PAIR_CENTRAL_BIN`). Missing or non-executable values fail fast with exit `2`. |
| `--central-portal-socket <name>` | Single-segment socket filename for Central's portal endpoint (defaults to `signin.sock`). Pass `mcp-portal.sock` when Central serves the portal on that separate socket. |
| `--central-kek-file <path>` | Optional owner-only `0600` regular file passed to Central as `ticketSigningKekFile`. Use only with a Central build that supports `ticketSigningKekFile`. |
| `--composer` | Starts `composer-proxy-node serve` and verifies readiness, `0600` `composer.sock` mode, and clean shutdown. |
| `-h`, `--help` | Prints concise usage to stdout and exits `0`. |

## Observed lifecycle and assertions

1. **Isolated loopback root:** Creates a temporary `mkdtemp` root (`HOME` and `TMPDIR` pointed at the root) with ephemeral loopback ports, a `0600` root key ring, `0600` secrets, and generated JSONC configurations.
2. **Process startup and readiness:** Launches `tool-host-node portal`, `codex-router central serve`, optional `composer-proxy-node serve`, and `sign-in-host-node serve`, waiting for each process's structured readiness line (`mcp-portal`, `central listening:`, `composer-proxy`, `sign-in listening:`).
3. **Private Unix sockets:** Checks via `lstat` that `signin.sock`, the configured Central portal socket, `vault-oauth.sock`, and (with `--composer`) `composer.sock` are owned by the current UID with mode `0600`.
4. **Discovery and JWKS:** Verifies `GET /.well-known/fleet-login` returns `200` with the expected `link_url` template and `GET /api/auth/jwks` returns `200` with at least one non-empty `kid`.
5. **Owner enrollment and organization creation:** Obtains a loopback owner session via `POST /api/staging-verification/owner-session`, enrolls the synthetic owner via TOTP, and creates an organization via `POST /api/auth/organization/create` backed by live Central.
6. **Unauthenticated Central link refusals:** Verifies `GET /v1/organizations/<org>/link` returns `426` and a WebSocket upgrade to `/v1/organizations/<org>/ws/web` is refused with `401` (no upgrade).
7. **Authenticated Chromium navigation:** Opens headless Playwright Chromium with the enrolled owner cookie and visits `/approvals`, `/organization-admin`, `/machines`, `/people`, and `/me`, asserting HTTP `200`, canonical pathname, visible `[data-sign-in-island-mounted]`, and zero page errors, console errors, or CSP violations.
8. **Owned shutdown and cleanup:** Sends `SIGTERM` to all child processes in reverse startup order, asserts every process exits with code `0` and `signal: null`, verifies no `.sock` entries remain under the temporary root, and removes the temporary root. Prints `Loopback Tier 3 passed, including shutdown.` on success.

## Failures that matter

- Missing or non-executable `--central-bin` / `SIGN_IN_PAIR_CENTRAL_BIN` or invalid flags (expected exit `2` with usage on stderr).
- Any child failing to reach readiness, any socket created outside `0600` or current UID, or any non-zero exit / signal / leftover socket on shutdown.
- Failed discovery, empty JWKS, failed owner enrollment or organization creation, accepted unauthenticated link upgrade, or any browser navigation failure, missing mounted island, console/page error, or CSP violation.

## Unverified boundaries

- **Production Router `wss://` WebPKI dialing:** Requires HTTPS/Tailscale Serve and is not exercised by loopback Tier 3 (explicitly printed at the start of each run).
- **Composer live inference:** `--composer` verifies Composer daemon startup, `0600` socket readiness, and shutdown only. Local stubbed `/api/ui/compose` NDJSON streaming is covered by Tier 1 (`packages/sign-in-host-node/src/self-hosted-node-stack-smoke.host.e2e.test.ts`).
- **Separate portal socket and KEK signing:** The portal uses `signin.sock` by default. Pass `--central-portal-socket mcp-portal.sock` when Central serves the portal on a separate socket, and `--central-kek-file <private-file>` only with a Central build that supports `ticketSigningKekFile`. Live HTTP MCP requests to `tool-host-node portal` against Central are not yet driven by this loopback gate.
- **External providers and hosted cutover:** Live identity providers, physical passkeys, Turnstile challenge completion, public HTTPS/WSS Router dialing, and hosted production deployment remain separate proofs.
