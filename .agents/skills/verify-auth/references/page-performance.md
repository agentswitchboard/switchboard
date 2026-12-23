# Page performance

Cold-load Chromium performance verification for Switchboard sign-in pages, covering public and fail-closed staging-authenticated origins via `pnpm verify:sign-in:perf`, all seven signed-out and signed-in routes on local Node (SQLite) and Cloudflare `workerd` (D1) harnesses, BEFORE/AFTER Markdown diffs, optional fail-open OTLP export to a local Victoria stack, and the nightly CI workflow.

## What it proves

- **Origin CLI (`pnpm verify:sign-in:perf --origin <url>`)**: proves that cold Chromium navigations to the requested routes return HTTP `200` with `text/html` on the exact URL, finish font loading, record numeric navigation/paint/payload/startup/health observations under `desktop` or `mobile-wan` profiles, and stay within optional JavaScript transfer (`--max-js-bytes`) and request-count (`--max-js-requests`) budgets. By default it is read-only and signed-out; passing `--staging-secret-env <env>` exercises an explicit fail-closed staging-authenticated session on eligible staging issuers only.
- **Local report projection & OTLP export (`pnpm verify:sign-in:perf --from-e2e-report <path>`)**: reads `SWITCHBOARD_PERF_REPORT_PATH` JSON emitted by `page-performance.host.e2e.test.ts`, formats plain summary tables by default (or median-only Markdown summary tables with `--markdown-summary` and BEFORE → AFTER deltas with `--baseline <path>`), enforces optional budgets, and optionally exports scrubbed metrics, startup waterfall traces, and run summaries via OTLP HTTP to a collector such as local Victoria (`--otlp-endpoint` or `OTEL_EXPORTER_OTLP_ENDPOINT`). Collector unavailability prints a stderr notice and leaves the report's underlying exit verdict intact (`0` on `PASS`, `1` on measurement or budget `FAIL`).
- **Local dual-host all-pages E2E (`page-performance.host.e2e.test.ts`)**: proves that all seven sign-in pages (`/sign-in`, `/me`, `/organization-admin`, `/people`, `/machines`, `/approvals`, `/device`) render cleanly in fresh Chromium contexts on both Node (SQLite) and Cloudflare `workerd` (D1) with dual-host `Server-Timing` headers, module preloads, first contentful paint, `cumulativeLayoutShift`, and a useful-interaction mark, and without console errors, page errors, failed asset requests, duplicate JavaScript requests, duplicate session fetches, duplicate WebSocket token mints/connections on `/approvals` and `/organization-admin`, or JavaScript payload/request regressions (`jsDecodedBytes <= 820_000` and `jsRequestCount <= 52` on all non-`/sign-in` routes; `jsTransferBytes < 1_000_000` on all seven routes). When both `wsMintStartOffsetMs` and `shellMountedMs` are present on `/approvals`, `/organization-admin`, or `/machines`, it asserts `wsMintStartOffsetMs < shellMountedMs` (see Structural invariants below for which marks are unconditionally required vs verified by inspecting the JSON report).
- **Populated `/approvals` cold load under Mobile WAN (same file, Cloudflare leg)**: proves that a populated `/approvals` queue reaches first and largest contentful paint, dials the prebooted WebSocket before shell mount (`wsDialStartOffsetMs < shellMountedMs`), and renders its first enabled approval row under throttled network and CPU, within the same structural bounds. It does not activate the row.

## Prerequisites

- Node 24.7.0, the pnpm version in `package.json`, `pnpm install --frozen-lockfile`, and Playwright Chromium installed.
- **`pnpm build` completed first** for BOTH `page-performance.host.e2e.test.ts` AND `pnpm verify:sign-in:perf` (`scripts/verify-auth/export-local-perf-report.ts` imports `packages/sign-in-core/dist/index.js`).
- For signed-out `--origin` runs: network reachability to the target `http://` or `https://` origin; no credentials, cookies, or secrets are required.
- For `--staging-secret-env <ENV>`: the target origin must satisfy `isStagingVerificationIssuer` (production domains are refused fail-closed before any network call) and the named environment variable must hold the staging verification credential. Never print or commit credential values.
- For `--otlp-endpoint` / `OTEL_EXPORTER_OTLP_ENDPOINT`: optional local OpenTelemetry/Victoria collector (`http://127.0.0.1:4318`); unavailable collectors fail open with a stderr notice without overriding the underlying `PASS`/`FAIL` exit code.

## Entry points

Run from the repository root after `pnpm build`:

### 1. Origin & report CLI (`scripts/verify-auth/page-performance.ts`)

```sh
pnpm verify:sign-in:perf --origin <https://...> \
  [--runs <N>] [--profile desktop|mobile-wan] [--evidence-dir <dir>] \
  [--timeout-ms <ms>] [--routes <csv>] [--max-js-bytes <bytes>] \
  [--max-js-requests <count>] [--baseline <path>] [--markdown-summary] \
  [--otlp-endpoint <url>] [--staging-secret-env <ENV>] [--help]
```

Or project/export a local E2E report without launching Chromium:

```sh
pnpm verify:sign-in:perf --from-e2e-report <path> \
  [--baseline <path>] [--max-js-bytes <bytes>] [--max-js-requests <count>] \
  [--markdown-summary] [--otlp-endpoint <url>]
```

Defaults: `--runs 3` (allowed range: `1..50`), `--profile desktop`, `--timeout-ms 30000`, `--routes /sign-in,/api/auth/error` (or the five signed-in SPA routes `/approvals,/organization-admin,/machines,/people,/me` — excluding `/device` — when `--staging-secret-env` is supplied).

Each `--origin` run opens a fresh Chromium context (`serviceWorkers: 'block'`, with `393×852` viewport + CDP 80 ms RTT / 1.25 MB/s down / 250 KB/s up / 4× CPU when `--profile mobile-wan`), navigates to each route, requires HTTP `200` with `text/html` on the exact URL, waits for `document.fonts.status === 'loaded'` and all tracked JS/CSS/font asset requests to settle, and prints a per-route median and nearest-rank p95 (`ceil(0.95 * N)`) plain summary table by default (or a median-only Markdown table with `--markdown-summary`). Built-in routes `/sign-in` and `/api/auth/error`, plus authenticated `--staging-secret-env` routes, additionally enforce island readiness and `jsRequestCount >= 1`; custom signed-out paths do not. Exits `0` on `PASS` and `1` on `FAIL`, invalid arguments, or a verifier error.

### 2. Local dual-host all-pages E2E harness

```sh
pnpm exec vitest run --config vitest.config.ts --project e2e-host \
  packages/sign-in-test-support/src/page-performance.host.e2e.test.ts
```

Optional environment variables:

- `SIGN_IN_TEST_HOST=node` or `SIGN_IN_TEST_HOST=cloudflare` — restrict the run to a single host (defaults to running both `node` and `cloudflare`).
- `SWITCHBOARD_PERF_REPORT_PATH=<path>` — write a private (`0600`) JSON report of every host, profile, and route observation outside Git (consumed by `pnpm verify:sign-in:perf --from-e2e-report <path>`).

The suite bootstraps an owner admin session and a stand-in Central approvals WebSocket origin, then measures all seven routes in fresh Chromium contexts (`serviceWorkers: 'block'`):

- Signed-out: `/sign-in` (Turnstile script stubbed so readiness does not depend on the external vendor network)
- Signed-in: `/me`, `/organization-admin`, `/people`, `/machines`, `/approvals`, `/device`

A second case, `measures populated /approvals cold-load paint and TTUI under mobile WAN throttling`, runs only on `cloudflare` (skipped when `SIGN_IN_TEST_HOST=node`). It seeds the stand-in Central with one waiting provider approval, one ended approval and one pending `sessionAdmission` session approval, then measures `/approvals` once in a `393×852` context with CDP network and CPU emulation (`latencyMs: 80`, `downloadBytesPerSec: 1_250_000`, `uploadBytesPerSec: 250_000`, `cpuThrottleRate: 4`). Readiness waits for the first `[data-approval-row]`. With this case's `usefulSelector`, `timeToUsefulInteractionMs` records the next `requestAnimationFrame` timestamp after `[data-approval-row]:not([disabled])` first matches. It marks row availability; the test does not click or activate the row, so no response to interaction is measured.

### 3. Nightly CI workflow (`.github/workflows/nightly-page-performance.yml`)

Scheduled daily at `08:00 UTC` (and manually via `workflow_dispatch`), running both `SIGN_IN_TEST_HOST=cloudflare` and `SIGN_IN_TEST_HOST=node` `page-performance.host.e2e.test.ts`, formatting Markdown summaries via `pnpm verify:sign-in:perf --from-e2e-report ... --markdown-summary` into `$GITHUB_STEP_SUMMARY`, and uploading a 30-day JSON artifact. This is an observational trend job, not a required PR gate.

## Collected metrics

Each successful navigation produces a `measured` sample validated by `pagePerformanceMetricsSchema` in [page-performance-observation.ts](../../../../packages/sign-in-test-support/src/test-fixtures/page-performance-observation.ts):

| Group | Fields |
| --- | --- |
| Navigation & server timing (ms) | `htmlTtfbMs` (`responseStart`), `domContentLoadedMs` (`domContentLoadedEventEnd`), `loadMs` (`loadEventEnd`), `serverTimingTotalMs` (parsed from `PerformanceNavigationTiming.serverTiming` `total`, nullable), `serverTimingColdStart` (parsed from `serverTiming` `cold` description `'1'`/`'0'`, nullable boolean) |
| Paint, layout & interaction (ms / score, nullable) | `firstContentfulPaintMs` (`first-contentful-paint`), `largestContentfulPaintMs` (last buffered `largest-contentful-paint`), `cumulativeLayoutShift` (buffered `layout-shift` sum excluding `hadRecentInput`), `timeToUsefulInteractionMs` (with a `usefulSelector`: next `requestAnimationFrame` timestamp after the selector first matches; without one: default fallback after readiness and font loading) |
| Startup marks (ms, nullable) | `shellMountedMs` (`sb:shell-mounted`), `wsDialStartOffsetMs` (`sb:ws-dial-start`), `wsOpenOffsetMs` (`sb:ws-open`), `approvalsWaitingMs` (`sb:approvals-waiting-loaded`) |
| Asset payload & counts | `jsTransferBytes`, `jsDecodedBytes`, `jsRequestCount`, `duplicateJsRequestCount` (script requests minus unique script URLs), `modulePreloadCount` (`link[rel="modulepreload"]` in the document), `cssTransferBytes`, `fontTransferBytes` |
| Auth & WebSocket startup | `getSessionCount` (`GET /api/auth/get-session`), `wsTokenMintCount` (`POST /ws/web-token` or `POST /api/fleet/organizations/:orgId/ws/web-token`), `wsMintStartOffsetMs` (nullable), `wsMintDurationMs` (nullable), `wsConnectCount` (`ws://` or `wss://` ending in `/ws/web`) |
| Health counters | `consoleErrors`, `pageErrors`, `failedAssetRequests` (HTTP `>= 400` or failed network request for scripts, stylesheets, fonts, images, media, manifest, or texttrack) |

Failed navigations, non-200 or redirected document responses, and observation errors produce `{ kind: 'unavailable', reason: 'navigation-failed' | 'unexpected-document' | 'observation-failed', status: number | null }`.

## Structural invariants

- **Local dual-host E2E (`page-performance.host.e2e.test.ts`)** checks all seven routes on both `node` and `cloudflare`:
  - `sample.kind === 'measured'` after the route-specific readiness locator settles and `document.fonts.status === 'loaded'`.
  - `serverTimingTotalMs !== null` and `serverTimingColdStart !== null` on BOTH `cloudflare` and `node`.
  - `cumulativeLayoutShift !== null`, `firstContentfulPaintMs !== null`, and `timeToUsefulInteractionMs !== null`.
  - `consoleErrors === 0`, `pageErrors === 0`, `failedAssetRequests === 0`.
  - `jsRequestCount >= 1` and `jsDecodedBytes > 0`; on every non-`/sign-in` route (`/me`, `/organization-admin`, `/people`, `/machines`, `/approvals`, `/device`), `jsRequestCount <= 52` and `jsDecodedBytes <= 820_000` (static first-load closure budget `<= 820_000` B and `< 50` files for the five SPA routes — and `<= 620_000` / `<= 825_000` for ceremony/`/device` — is checked separately in `packages/sign-in-core/src/pages/island-lazy-markdown-chunks.unit.test.ts`).
  - `modulePreloadCount > 0` and `duplicateJsRequestCount === 0`.
  - `getSessionCount === 0` on `/organization-admin` and `getSessionCount <= 1` on all other routes.
  - `jsTransferBytes < 1_000_000` (`jsTransferCeiling`, a transfer measure).
  - **Conditional desktop Preboot check:** on `/approvals`, `/organization-admin`, and `/machines`, when both `wsMintStartOffsetMs` and `shellMountedMs` are non-null, asserts `wsMintStartOffsetMs < shellMountedMs`. Because only `/approvals` unconditionally asserts `shellMountedMs !== null` and only `/approvals` and `/organization-admin` unconditionally assert `wsTokenMintCount === 1` and `wsConnectCount === 1`, confirm non-null marks and actual ordering on `/machines` (and `/organization-admin`) by inspecting the `SWITCHBOARD_PERF_REPORT_PATH` JSON report (or record any null mark as a gap).
  - On `/organization-admin` and `/approvals`: `wsTokenMintCount === 1`, `wsConnectCount === 1`, `wsDialStartOffsetMs !== null`, `wsOpenOffsetMs !== null`; on `/approvals`, `shellMountedMs !== null` and `approvalsWaitingMs !== null`.
  - **Populated Mobile WAN `/approvals` (Cloudflare only):** applies the same checks and unconditionally requires `largestContentfulPaintMs !== null`, `wsDialStartOffsetMs !== null`, `shellMountedMs !== null`, and `wsDialStartOffsetMs < shellMountedMs`.
- **Origin CLI (`scripts/verify-auth/page-performance.ts`)**:
  - Every run of every requested route must be `measured` (HTTP `200`, `text/html`, exact URL, fonts loaded, and all tracked JS/CSS/font assets settled before cutoff).
  - Built-in routes `/sign-in` and `/api/auth/error` additionally require their mounted Switchboard island view (`[data-sign-in-island-mounted] [data-sb-view="sign-in-card"]` and `[data-sign-in-island-mounted] [data-sb-view="auth-error"]`) and `jsRequestCount >= 1`.
  - When `--max-js-bytes <n>` is provided, every measured run on every route must satisfy `jsTransferBytes <= maxJsBytes`.
  - When `--max-js-requests <n>` is provided, every measured run on every route must satisfy `jsRequestCount <= maxJsRequests`.

## Evidence output, OTLP telemetry and privacy

- Passing `--evidence-dir <dir>` to a live `--origin` run of `pnpm verify:sign-in:perf` creates `<dir>` with mode `0700` (if needed) and writes `<dir>/page-performance-report.json` with mode `0600` (`--evidence-dir` is rejected in `--from-e2e-report` mode).
- `page-performance-report.json` (from live `--origin` runs) and projected in-memory reports (from `--from-e2e-report`, which reads the raw `{ hosts: hostReports }` file emitted by `SWITCHBOARD_PERF_REPORT_PATH`) contain `origin` (sanitized to `'staging'` in `staging-authenticated` mode or `'cloudflare'`/`'node'` for local host projections, and normalized via `new URL(origin).origin` in signed-out `--origin` mode), `profile` (`'desktop' | 'mobile-wan'`), `mode` (`'signed-out' | 'local-fixture' | 'staging-authenticated'`), optional `host` (`'node' | 'cloudflare'`), `timestamp` (from HTTP `Date` header, evidence dir mtime, or `'unavailable'`), `verdict` (`PASS` or `FAIL`), optional `maxJsBytes`, optional `maxJsRequests`, `budgetFailures`, and `routes` (each with `route`, `samples`, and per-metric `summaries` containing `median`, nearest-rank `p95`, `min`, and `max`).
- Every sample is projected through `projectPagePerformanceSample` (a Zod schema) before serialization so cookies, headers, tokens, credentials, and response bodies are never written. Route redaction differs by output mode: `staging-authenticated` JSON reports, `--from-e2e-report` projections, Markdown tables (`formatPerformanceMarkdown`), and OTLP exports (`page-performance-otlp.ts`) scrub route strings via `reportRoute`; signed-out `--origin` JSON and plain summary tables retain the normalized `origin` and custom `--routes` paths unredacted, so do not pass identifying or sensitive paths in signed-out `--routes`.
- When `--otlp-endpoint` or `OTEL_EXPORTER_OTLP_ENDPOINT` is set, `scripts/verify-auth/page-performance-otlp.ts` refuses URLs containing credentials, query strings, or fragments, sets `redirect: 'error'` and a 3 s `AbortSignal.timeout`, tags `service.name="switchboard-page-perf"`, `dev.runtime.flavor` (`profile`), `dev.target.mode`, and `host` (`cloudflare` | `node` | `remote`), skips undated reports cleanly, and fails open without printing endpoint details.
- Keep `--evidence-dir` and `SWITCHBOARD_PERF_REPORT_PATH` outputs outside Git.

## Known limits

- Signed-out `pnpm verify:sign-in:perf` without `--staging-secret-env` cannot observe authenticated pages against deployed origins; `--staging-secret-env` refuses production origins fail-closed and works only against staging issuers that enable the staging verification entry.
- Local dual-host E2E timings reflect loopback Node (SQLite) and Miniflare `workerd` (D1) harnesses with stubbed Turnstile on `/sign-in` and stand-in Central approvals, not Cloudflare edge latency, cold-start jitter, Workers `performance.now()` production CPU-clock behavior, CDN caching, or live identity-provider/Central RTT.
- Structural invariants enforce health counters, dual-host `Server-Timing`, single-fetch/single-WS-mint bounds, preboot ordering, preload and duplicate-request bounds, non-null paint/CLS/useful-interaction marks, and JS byte/request ceilings rather than wall-clock millisecond SLAs across heterogeneous hardware. Report measured paint and interaction times as observations, not as pass thresholds.
- The Mobile WAN case is CDP emulation in Chromium on loopback `workerd`. It does not observe a physical phone, Safari, hosted HTTP/2 or HTTP/3, or edge compression, and it has no Node leg.
- Every run blocks service workers (`serviceWorkers: 'block'`) and uses a fresh Chromium context with an empty HTTP cache, so warm/cached repeat-visit behavior is not measured.
