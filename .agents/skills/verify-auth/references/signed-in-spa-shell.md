# Signed-in SPA shell, composition, Person Link persistence, Query layer & effect gates (V1–V5, V7)

Verification for the unified zero-SSR signed-in SPA shell (`/approvals`, `/approvals/<uuidv7>`, `/organization-admin`, `/machines`, `/people`, `/me`), authoritative `GET /api/fleet/signed-in-route-context` admission (`defaultPreload: false`), unified strict CSP with selective Preboot `2a` (`__switchboardPrebootPersonLink` on `/approvals`, `/organization-admin`, and `/machines` only), `<ChunkErrorBoundary>` + `lazyChunk` + non-null Suspense fallbacks, isolated ceremony/`/device`/legacy-people documents, build-time private route composition (`spa-route` and `document-link`), the Layer 1/3A router and network purity gate, the application-scoped `/ws/web` `PersonLinkStore` (single-socket persistence, generation-coordinated step-up, `operationId` retention, bfcache `pageshow` reload, unified sign-out teardown, and `401`/`303` `SignedOut` transition), the TanStack Query v5 data layer (`retry: false`, `networkMode: 'always'`, closed `PersonLinkQueryError` unions, synchronous P0 refusal eviction via `evictProtectedReads` + `pendingReads`, reactive Query on `/approvals` with Option A lazy `Decided` tab + D118 `readPersonApproval` first and `/machines` with `useInfiniteQuery`, and restricted-audit domain state), and the mechanical React effect-hook ban (`useEffect`, `useLayoutEffect`, `useInsertionEffect`) enforced via root `.oxlintrc.json` and `ui-architecture-gates.unit.test.ts`.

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

### 2. Private route composition, Preboot `2a`, bundle hygiene & Layer 1/3A purity (`V2` and `V1` bundle scan)

```sh
pnpm exec vitest run --config vitest.config.ts --project unit \
  packages/sign-in-core/src/pages/islands/signed-in-app-composition.unit.test.ts \
  packages/sign-in-core/src/pages/islands/signed-in-app-factory.unit.test.ts \
  packages/sign-in-core/src/pages/islands/browser-person-link.unit.test.ts \
  packages/sign-in-core/src/pages/page-document.unit.test.ts \
  packages/switchboard-ui/src/primitives/chunk-error-boundary.unit.test.ts \
  packages/switchboard-auth-ui/src/ui-architecture-gates.unit.test.ts
```

Run the embedded production asset scan alongside it to verify lazy TipTap/composer chunks, isolated `ceremony`/`device` closures, and zero DevTools or dynamic code execution (`eval` / `new Function`):

```sh
pnpm exec vitest run --config vitest.config.ts --project unit \
  packages/sign-in-core/src/pages/island-lazy-markdown-chunks.unit.test.ts
```

## Person Link persistence and Query layer (V3, V4, V5)

### 3. Dual-host Chromium single-socket persistence, bfcache reload, unified sign-out & `401`/`303` `SignedOut` (`V3`)

```sh
SIGN_IN_TEST_HOST=node pnpm exec vitest run --project e2e-host \
  packages/sign-in-test-support/src/signed-in-person-link-persistence.host.e2e.test.ts
SIGN_IN_TEST_HOST=cloudflare pnpm exec vitest run --project e2e-host \
  packages/sign-in-test-support/src/signed-in-person-link-persistence.host.e2e.test.ts
```

Omitting `SIGN_IN_TEST_HOST` executes both `node` (SQLite) and `cloudflare` (`workerd` + D1) in one run. Pass `-t "<case title>"` to isolate a single case during diagnosis.

### 4. Deterministic `PersonLinkStore` step-up concurrency, close `4104`, `operationId` retention, Query factories & reactive Approvals/Machines (`V4`, `V5`)

```sh
pnpm exec vitest run --config vitest.config.ts --project unit \
  packages/sign-in-core/src/pages/islands/person-link-store.unit.test.ts \
  packages/sign-in-core/src/pages/islands/person-link-query-factories.unit.test.ts \
  packages/sign-in-core/src/pages/islands/live-approvals-view.unit.test.ts \
  packages/sign-in-core/src/pages/islands/live-session-approvals.unit.test.ts \
  packages/sign-in-core/src/pages/islands/machines-island.unit.test.ts
```

For D118 focused approval priority (`readPersonApproval` first on `/approvals/<id>`), run the self-parameterized dual-host browser suite (it loops both `node` and `cloudflare` internally in one run):

```sh
pnpm exec vitest run --config vitest.config.ts --project e2e-host \
  packages/sign-in-test-support/src/live-browser-approvals.host.e2e.test.ts
```

## Effect ban and architecture gates (V7)

### 5. Full check gate and syntax-aware effect-ban suite (`V7`)

```sh
pnpm check
pnpm exec vitest run --config vitest.config.ts --project unit \
  packages/switchboard-auth-ui/src/ui-architecture-gates.unit.test.ts
```

Run both commands from the repository root. `pnpm check` runs the workspace build before executing the lint, format, type-aware lint, and typecheck gates; `ui-architecture-gates.unit.test.ts` requires built workspace artifacts from `pnpm build` (or `pnpm check`).

## Required observations

Report exact commands, exit codes, pass/fail/skip counts, and every observation below:

- **Both hosts (`node` and `cloudflare`):** Confirm each leg runs on its declared host (`expect(harness.signInHost).toBe(host)`).
- **Zero-reload navigation & surviving state (`V1`):** Starting on `/me` with a seeded open compose draft and an open `⌘K` Agent Surface prompt, navigating `/me` -> `/people` -> `/approvals` -> `/organization-admin` -> browser Back (and navigating from a `⌘K` command match) keeps `documentLoadCount === 1`, preserves strict `===` identity on `window`, `[data-sb-frame="switchboard-shell"]`, and `[data-sb-compose-state="open"]`, and retains both compose draft text and open in-memory Agent Surface prompt state.
- **Unified strict CSP & selective Preboot `2a` (`V1`):** Direct document loads of `/me` and `/people` serve `connect-src 'self' <centralWebSocketOrigin>`, and omit `__switchboardPrebootPersonLink`, so the document itself mints nothing; once mounted, the shell opens the session's one link to count waiting approvals (`1` token mint, `1` passage); direct document loads of `/approvals`, `/organization-admin`, or `/machines` emit nonce'd `__switchboardPrebootPersonLink` (strict 2-key answer + exact URL validation, `personLinkSubprotocols` wire parity, 15s deadline + `pagehide` abort, synchronous `take()` handoff) and on normal startup mint once (`1` token mint, `1` Central WebSocket passage; a single recovery mint is permitted if an adopted preboot handoff expires after its 15s deadline) with `0` `securitypolicyviolation` events, `0` `pageerror` events, and `0` Central wire violations. Subsequent client-side SPA transitions reuse the mounted shell and shared `PersonLinkStore` socket without re-emitting a document script. Hovering Workspaces navigation warms only the route entry, tabs module, and `workspace-boards-tab` (never TipTap/Markdown composer or route-admission RPCs; direct reply/compose control hover warms the composer separately).
- **Authoritative live route facts (`V1`):** Client navigation to `/approvals` calls `GET /api/fleet/signed-in-route-context?route=/approvals` (`200`, `cache-control: no-store`), returning seeded `pendingDevices` and `hasEnrolledPasskey: true` matching a direct `/approvals` load and visible Approvals badge count.
- **Canonical vs malformed `/approvals/<requestId>` (`V1`):** Canonical lowercase UUIDv7 focuses the approval on both client and direct navigation; malformed segments (`/approvals/NOT-UUID`, uppercase UUIDv7, UUIDv4, trailing segments) return `404` directly and render the unavailable alert client-side before any `readPersonApproval` call reaches Central.
- **Role demotion, missing membership, session revocation & org switch (`V1`):**
  - Demoting `owner` to `member` returns `403 { kind: 'refused' }` on `/people` without rendering stale members or signing out (the member still reaches `/me` and `/organization-admin` with `showOrganizationAdmin: false`).
  - Clearing `session.activeOrganizationId` returns `403` and performs full document navigation to `/owner-ready` (`documentLoadCount === 2`).
  - Revoking the session returns `401` on route-context or `/ws/web-token` preboot and performs full document navigation to `/sign-in` (preserving `?approval=<uuidv7>` on focused approval routes).
  - Switching active organization performs a full document reload to `/approvals` (`documentLoadCount === 2`) and updates `session.activeOrganizationId`.
- **Isolated documents, tightened bundle closures & DevTools-free bundles (`V1`):** `/owner-ready`, `/api/auth/error`, `/consent`, `/api/auth/organization/people`, and `/sign-in` serve `ceremony-island-*.js` (`<= 620_000` B) with self-only `connect-src` (plus Turnstile on `/sign-in` only); `/device` serves `device-island-*.js` (`<= 825_000` B); none load `signed-in-app-island-*.js` or `__switchboardPrebootPersonLink`. Signed-in SPA routes stay `<= 820_000` B decoded across `< 50` static files with `DropdownMenu`, `Drawer`, `ProviderQuestionCard`, `SessionJoinApprovalCard`, TipTap/composer, and topology deferred off first load. Embedded assets and manifests contain zero `@tanstack/*-devtools`, `react-query-devtools`, `eval(`, or `new Function`.
- **Private route composition & Layer 1/3A purity (`V2`):**
  - Synthetic `extraSignedInRoutes` (`spa-route` + `document-link`) returns `200` with `cache-control: no-store`, unified CSP, and immutable custom asset on direct deep-link and reload through `createSignInHttpHandler()`, enforces `403` role refusal and `401`/redirect when signed out, and returns `404` when unregistered.
  - Unmodified primary clicks (`button: 0`, no modifiers) on `spa-route` intercept (`defaultPrevented === true`) and keep one mounted shell frame; modified/middle clicks (`metaKey`, `ctrlKey`, `shiftKey`, `altKey`, `button: 1`) and `document-link` clicks preserve native anchor behavior (`defaultPrevented === false`).
  - Public `createSignedInApp()` exposes only core routes with zero downstream identifiers in manifests, sources, or embedded assets.
  - `ui-architecture-gates.unit.test.ts` rejects planted `@tanstack/react-router`, `@tanstack/router-core`, and `fetch` references across `packages/switchboard-ui/src` and `packages/switchboard-auth-ui/src`.
- **Single-socket persistence across tabs (`V3`):** On both `node` and `cloudflare`, the link the shell opens on `/me` serves the whole walk: traversing `/me` -> `/people` -> `/approvals` -> `/organization-admin` (both Boards & Inbox and Manage sub-tabs) -> `/me` -> browser Back records exactly `mintCount === 1` (`POST .../ws/web-token`) and `wsOpenCount === 1` (`central.passages.length === 1`), with `0` `securitypolicyviolation` events, `0` `pageerror` events, `0` Central wire violations, and clean browser/harness teardown (no lingering browser or harness processes).
- **bfcache `pageshow` `persisted` reload, unified Security sign-out late-reply fencing & `401`/`303` `SignedOut` (`V3`):**
  - App-root `pageshow` listener triggers an immediate document reload on `persisted === true` after sign-out or organization switch before any person-scoped interaction or late reply mutates DOM.
  - Signing out from the Security view (`/me`) executes the same unified teardown as shell sign-out: closes the shared `/ws/web` socket, clears Agent Surface and Query cache state, fences any in-flight late reply so stale data never renders, and navigates to `/sign-in`.
  - A `401` or `303` (including `opaqueredirect` under `redirect: 'manual'`) response from `/ws/web-token` minting transitions `PersonLinkStore` to `SignedOut` without a recovery-mint retry loop and performs full document navigation to `/sign-in` (preserving `?approval=<uuidv7>` on focused approval routes).
- **Step-up concurrency, close `4104` & `operationId` retention (`V4`):** Under injected clocks and event barriers in `person-link-store.unit.test.ts`:
  - Concurrent `call()` and `sendOnce()` refusals with `secondFactorRequired` on connection generation `G` open at most one session-scoped confirmation modal naming the initiating action without deadlocking the transport queue, retire generation `G` once on confirmation, and retry each still-authorized call at most once with its original `operationId` and a fresh `correlationId`.
  - Declining confirmation or receiving a second `secondFactorRequired` settles explicitly as `not-confirmed` or refused without sending an unauthorized write or looping.
  - Disconnecting (including close `4104`) after sending a write triggers zero automatic write replay; explicit retry after navigating away and back reuses the retained `operationId` for an unchanged payload and mints a fresh `operationId` when the payload changes.
  - `401`/`303` mint refusal transitions directly to `SignedOut` without looping.
- **TanStack Query v5 factories, P0 refusal eviction & typed errors (`V5`):** In `person-link-query-factories.unit.test.ts` and `person-link-store.unit.test.ts`:
  - Central queries and mutations run with `retry: false`, `networkMode: 'always'`, `refetchOnWindowFocus: false`, and `refetchOnReconnect: false`; when `onlineManager.setOnline(false)` is active, a mutation settles immediately as `unavailable` and sends zero deferred frames when returning online (`onlineManager.setOnline(true)`).
  - **P0 refusal eviction:** `evictProtectedReads` synchronously clears cached data (`queryClient.getQueryData(key) === undefined`) on `notPermitted`, `authorityLapsed`, `sessionProofNotAccepted`, and `secondFactorRequired` (including while step-up confirmation is pending via `person-link-store.ts`). `createQueryLink.refuse` + `pendingReads` revokes in-flight queued reads on `notPermitted`, `authorityLapsed`, `sessionProofNotAccepted`, and standalone `sendOnce` `secondFactorRequired` (concurrent revocation of a second in-flight read while a `call()` confirmation prompt is pending remains an explicitly named open coverage boundary until observed).
  - Blocking transport and call refusals map to the closed `PersonLinkQueryError<TCallRefusal>` discriminated union with zero bare `reason: string` erasure, and query keys omit ephemeral `correlationId`/`operationId` values.
  - `/approvals` (`live-approvals-view.unit.test.ts` + `live-browser-approvals.host.e2e.test.ts`) uses reactive `useQuery` over `connection.checked` with Option A lazy `Decided` tab on inbox loads (`filter: 'waiting'` only on cold inbox load; `filter: 'all'` enabled when `Decided`/`All` is opened or on focused `/approvals/<id>` deeplinks) while preserving D118 (`readPersonApproval` sent first on `/approvals/<id>`) and transitioning to unavailable on failed Refresh. `/machines` (`machines-island.unit.test.ts`) uses reactive `useInfiniteQuery` + `useQuery`, `useTransition` for List→Map, and transitions to unavailable on failed Refresh.
  - When `readOrganizationChangeRecords` returns `notPermitted` while `listOrganizationWorkspaces` succeeds, the overview query resolves cleanly with `auditAccess: 'restricted'` instead of failing the route.
  - Per-mutation cache invalidation narrows post-mutation invalidation with `refetchType: 'none'` for the four single-domain mutations (`postToThread`, `sendPersonDirectNudge`, `decidePersonApproval`, `personSessionApproval`), leaving unrelated cached reads fresh in the same `sessionGeneration`, while all governance and machine-allowance mutations (`setMachineWorkspaceAllowance`, `createOrganizationWorkspace`, `revokeOrganizationMachineEnrollment`, `workspaceJoinRequest`, `workspaceMembership`) invalidate the full organization namespace with `refetchType: 'none'` via an exhaustive `switch`.
- **Mechanical effect ban, post-shadcn override & allowlist ratchet (`V7`):**
  - `pnpm check` exits `0` with all 12 gates passing (`build`, `cli-architecture`, `package-versions`, `zod-version`, `test-taxonomy`, `portal-architecture`, `portal-exports`, `portal-contracts`, `lint`, `format`, `type-aware-lint`, `typecheck`).
  - `packages/switchboard-auth-ui/src/ui-architecture-gates.unit.test.ts` exits `0` with `0` failed and `0` skipped tests, confirming:
    - All 6 `@shadcn/lint` rules remain enforced as `error` on all 6 UI scopes in root `.oxlintrc.json`, and the effect-ban override (`no-restricted-imports` + `no-restricted-properties` covering `useEffect`, `useLayoutEffect`, and `useInsertionEffect`) appears *after* the `@shadcn/lint` override so it cannot shadow it.
    - Zero `useEffect`, `useLayoutEffect`, or `useInsertionEffect` calls exist across governed signed-in and `/device` production files in `packages/sign-in-core/src/pages/` (excluding only signed-out ceremony files `sign-in-route.tsx` and `owner-ready-route.tsx`).
    - Planted-violation tests prove the syntax-aware scanner catches named imports, renamed imports, namespace/member calls (`React.useEffect`, `React.useLayoutEffect`, `React.useInsertionEffect`), destructured bindings (`const { useEffect } = React`), bracket access (`React["useEffect"]`), and re-exports, with zero false positives on `useState`, `useSyncExternalStore`, or ref cleanups.
    - Override-ordering and allowlist-ratchet checks reject placement before `@shadcn/lint`, any unexcluded governed `sign-in-core` file, or any file outside the exact 6-file Layer 1/3A allowlist.

## Known limits & open boundaries

- **Local fixture scope:** Local browser suites run against controlled identity providers, stubbed Turnstile, seeded passkey/device rows, and the loopback stand-in Central server. They do not establish live Central admission, hosted Cloudflare edge caching or Worker bindings, live OAuth providers, physical WebAuthn authenticators, multi-minute idle carrier/NAT WebSocket drops, or physical iOS Safari back/forward cache behavior.
- **Browser bfcache & multi-window boundaries:** Headless Chromium does not retain real bfcache entries for `Cache-Control: no-store` documents or pages with open WebSockets, so `V3` exercises the app-root `pageshow` guard via synthetic `PageTransitionEvent('pageshow', { persisted: true })`. Cross-window `BroadcastChannel` Query cache synchronization across separate browser tabs is out of scope.
- **Downstream private integration:** Real private distribution bundle integration and downstream symbol-leakage scans against public build artifacts remain outside the public synthetic unit proof.
- **Effect-ban exclusions & Layer 1/3A allowlist (`V7`):** Signed-out ceremony files (`packages/sign-in-core/src/pages/islands/sign-in-route.tsx`, `packages/sign-in-core/src/pages/islands/owner-ready-route.tsx`), test files and test harnesses (`*.test.*`, `*-test-harness.*`), and the 6 remaining Layer 1/3A boundary files tracked in the shrinking allowlist (`packages/switchboard-ui/src/agent-surface/agent-surface-frame.tsx`, `packages/switchboard-ui/src/agent-surface/agent-surface-portal.tsx`, `packages/switchboard-ui/src/markdown/tiptap-editor-inner.tsx`, `packages/switchboard-auth-ui/src/approvals/approvals-workbench-panel.tsx`, `packages/switchboard-auth-ui/src/approvals/use-approval-confirmation.ts`, `packages/switchboard-auth-ui/src/approvals/use-decided-approval-grace.ts`) remain outside the zero-effect ban. Static lint and syntax gates do not substitute for behavioral unit or dual-host browser proofs (`V1`–`V5`).
