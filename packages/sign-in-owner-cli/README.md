# Sign-in owner CLI

Requires Node.js >=24.7.0 with WebCrypto ML-DSA-65 and subtle.getPublicKey support.

Node client for native S256 authorization through a loopback callback, followed by live owner-management commands. It requests short-lived management credentials; expiration requires another authorization.

The checkout entrypoint `scripts/verify-auth/owner-cli.ts` loads the built owner CLI. Build the workspace before invoking it from the monorepo root.

```sh
mise exec node@24.7.0 -- pnpm exec tsx scripts/verify-auth/owner-cli.ts --help
```

Target JSON and token caches must be owned mode-0600 files outside Git checkouts. Organization, workspace and operation request UUIDs must be version 7. Credential output is created privately and requires a new destination file. `--no-browser` prints an authorization URL for another browser; each management request still checks the live Person and session.

## Fleet commands

`fleet-login`, `fleet-create-workspace`, `fleet-workspace-lookup` and `fleet-change-records` act on the organization's Fleet at central. They need `centralAdminAudience`, `centralPublicOrigin` and `ownerFleetCliClientId` in the target.

- **Sign-in:** native code + S256 through the loopback callback. `--no-browser` prints the URL for a browser on another machine. `--device` is not available yet: it exits non-zero and sends nothing.
- **Key binding:** the CLI makes an ML-DSA-65 key with an AKP public JWK. The token exchange binds a person-fleet access token and a refresh credential to that key with DPoP (t15e), and the refresh credential is useless without the key.
- **Requests:** each command POSTs sign-in's `/api/fleet/organizations/{organization}/ws/cli-token` with its DPoP credential (a POST proof for that exact URL, bound to the token) over Node's HTTP client, which sends no Origin, cookie or `Sec-Fetch-*` (`fetch` always adds `Sec-Fetch-Mode`, which the mint refuses). Sign-in answers `{ token, url }`: a 60-second single-use token and central's own `/ws/cli` URL. The CLI dials that URL only when it is exactly `/v1/organizations/{organization}/ws/cli` under the WebSocket origin the target's `centralPublicOrigin` names (`https:` becomes `wss:`; `http:` becomes `ws:` only on a loopback host), with no credentials, query or fragment; any other URL is not dialled and not retried. It dials directly, offering only the subprotocols `switchboard.v1` and `bearer.<token>`, and makes one typed person-link call to central over it. If the link does not open, it mints once more with `previousAttempt: "not-opened"` (so sign-in can set up again an organization central forgot) and dials once more; nothing else is retried.
- **Second factor:** if central answers `secondFactorRequired`, the CLI opens (or prints) the sign-in page and waits. After you confirm and press Enter, it refreshes with the same key and retries that command once, with the same operation ID. Typing `cancel` stops it, and nothing is retried.
- **Lost replies:** if central's reply is lost, repeat `fleet-create-workspace` with the same `--operation-id`; it will not run twice.

### Security: where the key lives

On macOS the 32-byte ML-DSA-65 seed and its refresh credential are kept in one login-Keychain item:
- service `dev.switchboard.fleet-cli`;
- account `<issuer>|<clientId>`;
- written through `/usr/bin/security` with the value on stdin, never on the command line.

**Any process running as you can read the seed through the security tool without a prompt.** The WebCrypto signing handle is always non-extractable. Refresh rotates the credential while keeping the same key.

A legacy or invalid record stops the command. Run fleet-login to replace it. Off macOS, with --memory-only, or when Keychain is unavailable, the CLI warns and keeps the credential in memory for one command. A failed write clears the retained seed. The next command needs a new sign-in. No key or credential is written to a file.
