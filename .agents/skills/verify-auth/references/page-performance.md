# Page performance

Cold-load Chromium performance verification for Switchboard sign-in pages, covering both read-only public routes on any HTTP(S) origin and all six signed-out and signed-in routes on local Node (SQLite) and Cloudflare `workerd` (D1) harnesses.

## What it proves

- **Public origin loop (`pnpm verify:sign-in:perf`)**: proves that cold, signed-out Chromium navigations to the requested public sign-in routes return HTTP `200` on the exact URL, finish font loading, record numeric navigation/payload/health observations, and stay within an optional JavaScript transfer budget (`--max-js-bytes`).
- **Local dual-host all-pages E2E (`page-performance.host.e2e.test.ts`)**: proves that all six sign-in pages (`/sign-in`, `/me`, `/organization-admin`, `/people`, `/approvals`, `/device`) render cleanly in fresh Chromium contexts on both Node (SQLite) and Cloudflare `workerd` (D1) with module preloads, first contentful paint and a useful-interaction mark, and without console errors, page errors, failed asset requests, duplicate JavaScript requests, duplicate session fetches, duplicate WebSocket token mints/connections, or excessive JavaScript payload growth.
- **Populated `/approvals` cold load under Mobile WAN (same file, Cloudflare leg)**: proves that a populated `/approvals` queue reaches first and largest contentful paint and renders its first enabled approval row under throttled network and CPU, within the same structural bounds. It does not activate the row.

## Prerequisites

- Node 24.7.0, the pnpm version in `package.json`, `pnpm install --frozen-lockfile`, and Playwright Chromium installed.
- For the local dual-host E2E test: `pnpm build` completed first.
- For the public origin CLI: network reachability to the target `http://` or `https://` origin. No credentials, cookies, or secrets are required.

## Entry points

Run from the repository root:

### 1. Read-only public origin CLI

```sh
pnpm verify:sign-in:perf --origin <https://...> \
  [--runs <N>] [--evidence-dir <dir>] [--timeout-ms <ms>] \
  [--routes <csv>] [--max-js-bytes <bytes>] [--help]
```

Defaults: `--runs 3` (allowed range: `1..50`), `--timeout-ms 30000`, `--routes /sign-in,/api/auth/error`.

Each run opens a fresh, signed-out Chromium context (`serviceWorkers: 'block'`), navigates to each route, requires HTTP `200` with `text/html` on the exact URL, verifies built-in route island readiness and `jsRequestCount >= 1` for `/sign-in` and `/api/auth/error`, waits for `document.fonts.status === 'loaded'` and all tracked JS/CSS/font asset requests to settle, and prints a per-route median and nearest-rank p95 (`ceil(0.95 * N)`) summary table. Exits `0` on `PASS` and `1` on `FAIL`, invalid arguments, or a verifier error.

### 2. Local dual-host all-pages E2E harness

```sh
pnpm exec vitest run packages/sign-in-test-support/src/page-performance.host.e2e.test.ts
```

Optional environment variables:

- `SIGN_IN_TEST_HOST=node` or `SIGN_IN_TEST_HOST=cloudflare` — restrict the run to a single host (defaults to running both `node` and `cloudflare`).
- `SWITCHBOARD_PERF_REPORT_PATH=<path>` — write a private (`0600`) JSON report of every host and route observation outside Git.

The suite bootstraps an owner admin session and a stand-in Central approvals WebSocket origin, then measures each route in a fresh Chromium context (`serviceWorkers: 'block'`):

- Signed-out: `/sign-in` (Turnstile script stubbed so readiness does not depend on the external vendor network)
- Signed-in: `/me`, `/organization-admin`, `/people`, `/approvals`, `/device`

A second case, `measures populated /approvals cold-load paint and TTUI under mobile WAN throttling`, runs only on `cloudflare` (it is skipped when `SIGN_IN_TEST_HOST=node`). It seeds the stand-in Central with one waiting provider approval, one ended approval and one pending `sessionAdmission` session approval, then measures `/approvals` once in a `393×852` context with CDP network and CPU emulation (`latencyMs: 80`, `downloadBytesPerSec: 1_250_000`, `uploadBytesPerSec: 250_000`, `cpuThrottleRate: 4`). Readiness waits for the first `[data-approval-row]`. With this case's `usefulSelector`, `timeToUsefulInteractionMs` records the next `requestAnimationFrame` timestamp after `[data-approval-row]:not([disabled])` first matches. It marks row availability; the test does not click or activate the row, so no response to interaction is measured.

## Collected metrics

Each successful navigation produces a `measured` sample validated by `pagePerformanceMetricsSchema` in [page-performance-observation.ts](../../../../packages/sign-in-test-support/src/test-fixtures/page-performance-observation.ts):

| Group | Fields |
| --- | --- |
| Navigation timing (ms) | `htmlTtfbMs` (`responseStart`), `domContentLoadedMs` (`domContentLoadedEventEnd`), `loadMs` (`loadEventEnd`) |
| Paint & interaction (ms, nullable) | `firstContentfulPaintMs` (`first-contentful-paint` paint entry), `largestContentfulPaintMs` (last buffered `largest-contentful-paint` entry), `timeToUsefulInteractionMs` (with a `usefulSelector`: the next `requestAnimationFrame` timestamp after the selector first matches, a row-availability mark with no activation; without one, the default fallback resolves inside the second `requestAnimationFrame` callback using the **first** callback's timestamp, after readiness and font loading) |
| Asset payload & counts | `jsTransferBytes`, `jsDecodedBytes`, `jsRequestCount`, `duplicateJsRequestCount` (script requests minus unique script URLs), `modulePreloadCount` (`link[rel="modulepreload"]` in the document), `cssTransferBytes`, `fontTransferBytes` |
| Auth & WebSocket startup | `getSessionCount` (`GET /api/auth/get-session`), `wsTokenMintCount` (`POST /api/fleet/organizations/:orgId/ws/web-token`), `wsMintStartOffsetMs` (nullable), `wsMintDurationMs` (nullable), `wsConnectCount` (`ws://` or `wss://` ending in `/ws/web`) |
| Health counters | `consoleErrors`, `pageErrors`, `failedAssetRequests` (HTTP `>= 400` or failed network request for scripts, stylesheets, fonts, images, media, manifest, or texttrack) |

Failed navigations, non-200 or redirected document responses, and observation errors produce `{ kind: 'unavailable', reason: 'navigation-failed' | 'unexpected-document' | 'observation-failed', status: number | null }`.

## Structural invariants

- **Local dual-host E2E (`page-performance.host.e2e.test.ts`)** checks every route on both `node` and `cloudflare`:
  - `sample.kind === 'measured'` after the route-specific readiness locator settles and `document.fonts.status === 'loaded'`.
  - `consoleErrors === 0`, `pageErrors === 0`, `failedAssetRequests === 0`.
  - `jsRequestCount >= 1` and `jsDecodedBytes > 0`; on `/approvals`, `jsRequestCount <= 55`.
  - `modulePreloadCount > 0` and `duplicateJsRequestCount === 0`.
  - `firstContentfulPaintMs !== null` and `timeToUsefulInteractionMs !== null`.
  - `getSessionCount === 0` on `/organization-admin` and `getSessionCount <= 1` on all other routes.
  - `jsTransferBytes < 1_000_000` (`jsTransferCeiling`, a transfer measure; the decoded first-load budget is a separate check in `packages/sign-in-core/src/pages/island-lazy-markdown-chunks.unit.test.ts`).
  - On `/organization-admin` and `/approvals`: `wsTokenMintCount === 1` and `wsConnectCount === 1` (proving the person-link token mint and WebSocket dial path ran once without duplicating or silently failing).
  - The populated Mobile WAN `/approvals` case applies the same checks and also requires `largestContentfulPaintMs !== null`.
- **Public origin CLI (`scripts/verify-auth/page-performance.ts`)**:
  - Every run of every requested route must be `measured` (HTTP `200`, `text/html`, exact URL, fonts loaded, and all tracked JS/CSS/font assets settled before cutoff).
  - Built-in routes `/sign-in` and `/api/auth/error` additionally require their mounted Switchboard island view (`[data-sign-in-island-mounted] [data-sb-view="sign-in-card"]` and `[data-sign-in-island-mounted] [data-sb-view="auth-error"]`) and `jsRequestCount >= 1`.
  - When `--max-js-bytes <n>` is provided, every measured run on every route must satisfy `jsTransferBytes <= maxJsBytes`.

## Evidence output and privacy

- Passing `--evidence-dir <dir>` to `pnpm verify:sign-in:perf` creates `<dir>` with mode `0700` (if needed) and writes `<dir>/page-performance-report.json` with mode `0600`.
- `page-performance-report.json` contains `origin`, `timestamp`, `verdict` (`PASS` or `FAIL`), optional `maxJsBytes`, `budgetFailures`, and `routes` (each with `route`, `samples`, and per-metric `summaries` containing `median`, nearest-rank `p95`, `min`, and `max`).
- Every sample is projected through `projectPagePerformanceSample` (a strict Zod schema) before serialization so only public route names and numeric observations cross the reporting boundary. Cookies, headers, tokens, credentials, and response bodies are never written.
- Keep `--evidence-dir` and `SWITCHBOARD_PERF_REPORT_PATH` outputs outside Git.

## Known limits

- `pnpm verify:sign-in:perf` is read-only and signed-out; it cannot observe authenticated pages (`/me`, `/organization-admin`, `/people`, `/approvals`, `/device`) against deployed origins.
- Local dual-host E2E timings reflect loopback Node (SQLite) and Miniflare `workerd` (D1) harnesses with stubbed Turnstile on `/sign-in` and stand-in Central approvals, not Cloudflare edge latency, cold-start jitter, CDN caching, or live identity-provider/Central RTT.
- Structural invariants enforce health counters, single-fetch/single-WS-mint bounds, preload and duplicate-request bounds, non-null paint and useful-interaction marks, and a JS transfer ceiling rather than wall-clock millisecond SLAs across heterogeneous hardware. Report the measured paint and interaction times as observations, not as pass thresholds.
- The Mobile WAN case is CDP emulation in Chromium on loopback `workerd`. It does not observe a physical phone, Safari, hosted HTTP/2 or HTTP/3, or edge compression, and it has no Node leg.
- Every run blocks service workers (`serviceWorkers: 'block'`) and uses a fresh Chromium context with an empty HTTP cache, so warm/cached repeat-visit behavior is not measured.
