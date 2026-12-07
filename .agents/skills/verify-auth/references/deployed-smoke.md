# Deployed sign-in smoke

Read-only post-deploy HTTP verification for any deployed Switchboard sign-in origin (Cloudflare staging, Cloudflare production, or another hosted HTTPS origin).

## What it proves

Proves that a deployed sign-in origin serves its public landing redirect, `/sign-in` HTML document with its strict Content-Security-Policy, all referenced content-hashed CSS and JS assets, the HTML `/api/auth/error` surface, and a non-empty `/api/auth/jwks` key set.

Scope limits: read-only GET checks do not prove interactive OAuth, Turnstile challenge completion, passkey ceremonies, rate-limit enforcement, or signed-in mutations. Those belong to local journeys and [staging sign-in](staging.md).

## Prerequisites

- Node 24.7.0, the pnpm version in `package.json`, and `pnpm install --frozen-lockfile` completed.
- Network reachability to the target `http://` or `https://` origin.
- No credentials, cookies, or secrets are required.

## Entry command

Run from the repository root:

```sh
pnpm verify:sign-in:deployed --origin <https://...> [--evidence-dir <dir>] [--timeout-ms <ms>]
```

Pass `--help` to see all options and the self-describing script contract in `scripts/verify-auth/deployed-smoke.ts`.

## Observations and adopted sources

1. **`root-redirect`** — `GET /` (with `redirect: 'manual'`) returns HTTP `303` and a `Location` header resolving to pathname `/sign-in` on the same origin.
   - Adopted source: [sign-in-http-handler.ts](../../../../packages/sign-in-core/src/better-auth/sign-in-http-handler.ts) (`GET /` unauthenticated `seeOtherPath('/sign-in')`) and [sign-in-navigation.ts](../../../../packages/sign-in-core/src/better-auth/sign-in-navigation.ts).
2. **`sign-in-page-and-csp`** — `GET /sign-in` returns HTTP `200` with `content-type` including `text/html`, a `content-security-policy` header enforcing `default-src`, `script-src` without `'unsafe-inline'`, `font-src` containing `'self'`, and `frame-ancestors 'none'`, and HTML referencing at least one content-hashed stylesheet (`sign-in-*.css`) and island script (`ceremony-island-*.js`).
   - Adopted source: [page-document.tsx](../../../../packages/sign-in-core/src/pages/page-document.tsx) (`pageContentSecurityPolicy`, `pageDocument`) and [embed-page-assets.ts](../../../../packages/sign-in-core/scripts/embed-page-assets.ts).
3. **`sign-in-assets`** — Every referenced `sign-in-*.css` and `ceremony-island-*.js` URL extracted from `/sign-in` returns HTTP `200` with a non-empty body and matching `content-type` (`text/css` for `.css`, `javascript` for `.js`).
   - Adopted source: [page-document.tsx](../../../../packages/sign-in-core/src/pages/page-document.tsx) (`pageAssetResponse`).
4. **`error-surface`** — `GET /api/auth/error` returns HTTP `200` with `content-type` including `text/html` and a non-empty HTML document (rejecting raw JSON).
   - Adopted source: [auth-error-page.tsx](../../../../packages/sign-in-core/src/pages/auth-error-page.tsx) (`renderAuthErrorPage`) and [sign-in-http-handler.ts](../../../../packages/sign-in-core/src/better-auth/sign-in-http-handler.ts).
5. **`jwks`** — `GET /api/auth/jwks` returns HTTP `200` with `content-type` including `application/json` and JSON containing a non-empty `keys` array where every key includes non-empty string `kty` and `kid` fields.
   - Adopted source: [sign-in-jwks-response.ts](../../../../packages/sign-in-core/src/better-auth/sign-in-jwks-response.ts) and [sign-in-request-handler.ts](../../../../packages/sign-in-core/src/response-release/sign-in-request-handler.ts).

## Failures that matter

- Non-303 response on `GET /`, missing `Location`, or redirect to another origin or pathname.
- Missing or weakened CSP (`'unsafe-inline'` in `script-src`, missing `font-src 'self'`, missing `default-src`, or `frame-ancestors` other than `'none'`).
- Missing hashed CSS/JS references on `/sign-in`, or any referenced asset returning non-200, empty body, or wrong `content-type`.
- `/api/auth/error` returning raw JSON or non-200 instead of the HTML error document.
- `/api/auth/jwks` returning non-200, invalid JSON, or an empty `keys` array.

## Evidence and cleanup

- Evidence: writes `deployed-smoke-report.json` (mode `0600`) to `--evidence-dir` (or a private `0700` temporary directory under `os.tmpdir()` when omitted) containing `origin`, `timestamp`, `verdict`, per-check results, fetched asset paths/status/byteCount, and parsed CSP directives. Cookies and secrets are never written.
- Exit code: `0` on `PASS`, `1` on `FAIL` or invalid arguments.
- Cleanup: read-only GET requests start no background processes and mutate no remote state. Keep `--evidence-dir` outside Git; delete any temporary directory only after reading the report if you do not need to retain it.
