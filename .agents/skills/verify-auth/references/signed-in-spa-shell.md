# Signed-in SPA shell & composition (V1, V2)

Verification for the unified zero-SSR signed-in SPA shell (`/approvals`, `/approvals/<uuidv7>`, `/organization-admin`, `/people`, `/me`), authoritative `GET /api/fleet/signed-in-route-context` admission, unified strict CSP with selective 60s `/ws/web-token` preboot, isolated ceremony/`/device`/legacy-people documents, build-time private route composition (`spa-route` and `document-link`), and the Layer 1/3A router and network purity gate.

## Prerequisites

- Node 24.7.0, the pnpm version in `package.json`, `pnpm install --frozen-lockfile`, `pnpm build` (rebuilds embedded `sign-in-page-assets` and the Cloudflare Worker bundle), and Playwright Chromium installed.
- No external network, live OAuth credentials, or secrets are required; browser cases run on loopback with a stand-in Central approvals server.

## Entry points

Run from the repository root after `pnpm build`.

### 1. Dual-host Chromium SPA navigation, admission & strict CSP (`V1`)

```sh
SIGN_IN_TEST_HOST=node pnpm exec vitest run --project e2e-host \
  packages/sign-in-test-support/src/signed-in-spa-navigation.host.e2e.test.ts
SIGN_IN_TEST_HOST=cloudflare pnpm exec vitest run --project e2e-host \
  packages/sign-in-test-support/src/signed-in-spa-navigation.host.e2e.test.ts
```

Omitting `SIGN_IN_TEST_HOST` executes both `node` (SQLite) and `cloudflare` (`workerd` + D1) in one run. To isolate a single case during upkeep or diagnosis, pass `-t "<case title>"`.

### 2. Private route composition, bundle hygiene & Layer 1/3A purity (`V2` and `V1` bundle scan)

```sh
pnpm exec vitest run --config vitest.config.ts --project unit \
  packages/sign-in-core/src/pages/islands/signed-in-app-composition.unit.test.ts \
  packages/switchboard-auth-ui/src/ui-architecture-gates.unit.test.ts
```

Run the embedded production asset scan alongside it to verify lazy TipTap/composer chunks, isolated `ceremony`/`device` closures, and zero DevTools or dynamic code execution (`eval` / `new Function`):

```sh
pnpm exec vitest run --config vitest.config.ts --project unit \
  packages/sign-in-core/src/pages/island-lazy-markdown-chunks.unit.test.ts
```

## Required observations

Report exact commands, exit codes, pass/fail/skip counts, and every observation below:

- **Both hosts (`node` and `cloudflare`):** Confirm each leg runs on its declared host (`expect(harness.signInHost).toBe(host)`).
- **Zero-reload navigation & surviving state (`V1`):** Starting on `/me` with a seeded open compose draft and an open `⌘K` Agent Surface prompt, navigating `/me` -> `/people` -> `/approvals` -> `/organization-admin` -> browser Back (and navigating from a `⌘K` command match) keeps `documentLoadCount === 1`, preserves strict `===` identity on `window`, `[data-sb-frame="switchboard-shell"]`, and `[data-sb-compose-state="open"]`, and retains both compose draft text and open in-memory Agent Surface prompt state.
- **Unified strict CSP & selective 60s token preboot (`V1`):** `/me` serves `connect-src 'self' <centralWebSocketOrigin>`, omits `__switchboardPrebootWebToken`, and triggers `0` `POST .../ws/web-token` requests across `/me` and `/people`; entering `/approvals` mints once (`1` token mint, `1` Central WebSocket passage) with `0` `securitypolicyviolation` events, `0` `pageerror` events, and `0` Central wire violations.
- **Authoritative live route facts (`V1`):** Client navigation to `/approvals` calls `GET /api/fleet/signed-in-route-context?route=/approvals` (`200`, `cache-control: no-store`), returning seeded `pendingDevices` and `hasEnrolledPasskey: true` matching a direct `/approvals` load and visible Approvals badge count.
- **Canonical vs malformed `/approvals/<requestId>` (`V1`):** Canonical lowercase UUIDv7 focuses the approval on both client and direct navigation; malformed segments (`/approvals/NOT-UUID`, uppercase UUIDv7, UUIDv4, trailing segments) return `404` directly and render the unavailable alert client-side before any `readPersonApproval` call reaches Central.
- **Role demotion, missing membership, session revocation & org switch (`V1`):**
  - Demoting `owner` to `member` returns `403 { kind: 'refused' }` on `/people` without rendering stale members or signing out (the member still reaches `/me` and `/organization-admin` with `showOrganizationAdmin: false`).
  - Clearing `session.activeOrganizationId` returns `403` and performs full document navigation to `/owner-ready` (`documentLoadCount === 2`).
  - Revoking the session returns `401` on route-context or `/ws/web-token` preboot and performs full document navigation to `/sign-in` (preserving `?approval=<uuidv7>` on focused approval routes).
  - Switching active organization performs a full document reload to `/approvals` (`documentLoadCount === 2`) and updates `session.activeOrganizationId`.
- **Isolated documents & DevTools-free bundles (`V1`):** `/owner-ready`, `/api/auth/error`, `/consent`, `/api/auth/organization/people`, and `/sign-in` serve `ceremony-island-*.js` with self-only `connect-src` (plus Turnstile on `/sign-in` only); `/device` serves `device-island-*.js`; none load `signed-in-app-island-*.js` or `__switchboardPrebootWebToken`. Embedded assets and manifests contain zero `@tanstack/*-devtools`, `react-query-devtools`, `eval(`, or `new Function`.
- **Private route composition & Layer 1/3A purity (`V2`):**
  - Synthetic `extraSignedInRoutes` (`spa-route` + `document-link`) returns `200` with `cache-control: no-store`, unified CSP, and immutable custom asset on direct deep-link and reload through `createSignInHttpHandler()`, enforces `403` role refusal and `401`/redirect when signed out, and returns `404` when unregistered.
  - Unmodified primary clicks (`button: 0`, no modifiers) on `spa-route` intercept (`defaultPrevented === true`) and keep one mounted shell frame; modified/middle clicks (`metaKey`, `ctrlKey`, `shiftKey`, `altKey`, `button: 1`) and `document-link` clicks preserve native anchor behavior (`defaultPrevented === false`).
  - Public `createSignedInApp()` exposes only core routes with zero downstream identifiers in manifests, sources, or embedded assets.
  - `ui-architecture-gates.unit.test.ts` rejects planted `@tanstack/react-router`, `@tanstack/router-core`, and `fetch` references across `packages/switchboard-ui/src` and `packages/switchboard-auth-ui/src`.

## Known limits & open boundaries

- **Layer 1 `SwitchboardShell` click interception (`A3`):** Primary-click interception on `SwitchboardShell` anchor links (rail, drawer, phone tabs, account menu, approvals chip) and the extra-navigation overflow prop live in `packages/switchboard-ui`. Until that Layer 1 seam lands, the `link` click mode in `signed-in-spa-navigation.host.e2e.test.ts` fails on real shell anchor clicks while the `history` mode exercises the SPA router, admission loader, CSP, and state survival end-to-end.
- **Local fixture scope:** Local browser suites run against controlled identity providers, stubbed Turnstile, seeded passkey/device rows, and the loopback stand-in Central approvals server. They do not establish live Central admission, hosted Cloudflare edge caching or Worker bindings, live OAuth providers, physical WebAuthn authenticators, or iOS Safari back/forward cache behavior.
- **Downstream private integration:** Real private distribution bundle integration and downstream symbol-leakage scans against public build artifacts remain outside the public synthetic unit proof.
