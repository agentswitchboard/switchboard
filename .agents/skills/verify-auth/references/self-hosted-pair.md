# Self-hosted pair, one command

The adopted design IDs below (`staging/R5`, `staging/R9`, `staging/V5`) refer to owner-held design documents that are not shipped in this repository. The expected behavior stated here is the authoritative public statement for this recipe, anchored in the [Node sign-in host README](../../../../packages/sign-in-host-node/README.md).

Expected result: one command brings up a self-hosted Switchboard pair (Central + Node Sign-in host) behind Tailscale Serve on macOS without touching any running production Router, verifies its live status and public HTTPS/WSS health routes, and stops cleanly with zero leftover listeners or Serve mappings.

Prerequisites:
- Logged-in macOS account with Node 24.7.0, `pnpm install --frozen-lockfile`, and `pnpm --filter '@agent-collaboration/sign-in-host-node...' build` completed.
- A `codex-router` binary that supports `central serve --help` (exit `0`).
- Tailscale connected to a tailnet with HTTPS certificates enabled and the pair's HTTPS ports (default `443` and `8443`) free of foreign Serve mappings.
- A private `pair.jsonc` (copied from [pair example](../../../../packages/sign-in-host-node/examples/pair.jsonc)) and a private `0600` secrets JSON file (`turnstileSecretKey`, `google.clientSecret`, `github.clientSecret`), both stored outside Git. Use a fresh pair name and short root (for the Unix socket byte limit) on a cold run.

Run from the repository root:

```sh
pnpm exec tsx scripts/verify-auth/self-hosted-pair.ts \
  --config /private/path/to/pair.jsonc \
  --central-bin /absolute/path/to/codex-router \
  --evidence-dir /private/path/to/evidence \
  --secrets-file /private/path/to/secrets.json \
  [--machine <second-pair-dns-name> [--https-sign-in <port>] [--https-central <port>]]
```

Pass `--help` to see all options and the self-describing contract.

Lifecycle steps and expected outcomes:
1. **Preflight & Router baseline:** Verifies `<central-bin> central serve --help` exits `0`. Records all running `codex-router` processes outside the pair root (`pid`, `ppid`, `user`, `lstart`, `command`), listeners on Router reserved ports (`18787`, `19741`, `19742`, `28741`, `43127`), `~/.codex-router*` folder metadata (`kind`, `ino`, `mode`, `uid`, `gid`, `mtimeMs`), and baseline `tailscale serve status --json`.
2. **`init` (twice):** Both invocations exit `0` and keep `config/central-serve.jsonc`, `config/sign-in-host-node.jsonc`, and `config/pair-ids.json` byte-identical (repeat `init` idempotency). If `--secrets-file` is supplied, populates the three empty provider/Turnstile fields in `<root>/config/sign-in.secrets.json` while preserving the generated auth secret and mode `0600`.
3. **Pre-start check & `start`:** Confirms both LaunchAgents for this pair are unloaded before starting (refuses to touch an already-running pair), then runs `switchboard-pair start` and asserts exit `0`.
4. **`status --json`:** Exits `0` with both LaunchAgents (`dev.switchboard.pair.<name>.central` and `.signin`) `loaded`, `owned: true`, and numeric PIDs; both local TCP listeners matching those PIDs; both HTTPS Serve mappings `own` with exact loopback targets; a non-empty pinned passkey RP ID; and config SHA-256 hashes matching the initialized files.
5. **`health --json`:** Exits `0` with all five local checks passing (`fleet-login`, `jwks`, `machine-link`, `web-link`, `rp-id`).
6. **`stop` & post-stop `status --json`:** `stop` exits `0`; post-stop `status --json` exits `0` with both LaunchAgents `unloaded`, both local ports empty, and both HTTPS mappings `unmapped`.
7. **Optional remote `health --json --machine <host>`:** When `--machine` is supplied, exits `0` with all four public checks passing (`fleet-login`, `jwks`, `machine-link`, `web-link`) and omits `rp-id`.
8. **Router post-check & evidence:** Re-captures the production Router snapshot and asserts exact equality with the baseline (zero PID, start-time, listener, or `~/.codex-router*` metadata drift). Writes `report.json` and step logs (`0600`) to `--evidence-dir`, surviving cleanup.

Owned cleanup: if a step fails after `start` begins, the script stops only the pair it started and still verifies the production Router snapshot. It never stops pre-existing pairs or the production Router.

Failures that matter: any nonzero exit on the happy path, repeat `init` mutating configs or IDs, unowned LaunchAgent or listener PID mismatch, foreign or missing Tailscale Serve mapping, missing RP ID pin, any failed `health` check, leftover jobs/listeners/Serve mappings after `stop`, or any change to the production Router's processes, reserved ports, or `~/.codex-router*` folders.

Gotchas:
- `switchboard-pair start` exits `2` if `sign-in.secrets.json` still has empty secret fields (omit `--secrets-file` only when targeting a pair whose secrets file is already populated).
- Keep real tailnet hostnames, emails, secrets, and `--evidence-dir` outside Git.
- This journey proves host lifecycle, Tailscale Serve wiring, public HTTPS/WSS health routes, RP ID pinning, and Router isolation. Interactive OAuth, Turnstile challenge completion, physical passkey registration, and hosted production deployment require separate proof.

Public contracts: [Node sign-in host](../../../../packages/sign-in-host-node/README.md) and [pair example](../../../../packages/sign-in-host-node/examples/pair.jsonc).
