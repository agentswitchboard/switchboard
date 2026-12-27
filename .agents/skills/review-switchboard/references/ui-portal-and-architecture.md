# UI, portal and architecture

Load this reference (from `<policy-revision>`) when a change touches `packages/sign-in-core/src/pages/**`, `packages/switchboard-ui/**`, `packages/switchboard-genui/**`, `packages/switchboard-auth-ui/**`, `packages/switchboard-ui-demo/**`, `packages/agent-portal-sdk/**`, `packages/config-contracts/**`, `packages/composer-proxy/**`, `packages/state-machine-core/**`, `packages/tool-*/**` (including legacy `tool-access-ui`), `packages/oauth-*/**`, `python/**`, `pnpm-lock.yaml`, a `package.json` or a `tsconfig*.json`.

## Screenshots-first UI design craft gate

The screenshots-first taste and craft checklist (inspection order, accepted-design fidelity, craft dimensions, Working vs Quality) lives only in [ui-taste-review.md](ui-taste-review.md). Load it for any change that can alter what a page renders; the [storyboard recipe](../../verify-auth/references/ui-taste-and-flow.md) owns capture, measurements and thresholds.

Local rules below (§4a, §4b, §5a, §5b) use six clauses: **Handle**, **Trigger** (visible in a diff), **Check**, **Source**, **Insufficient** (proof that does not satisfy the check) and **Retire** (what would let the rule go).

## 1. Package ownership

Keep each responsibility in its current owning package (AGENTS.md; `.cursor/rules/monorepo-rules.md`). A new wrapper layer, or logic moved across these lines, needs an agreed ownership change.

| Package (`@agent-collaboration/...`) | Owns | Must not take on |
| --- | --- | --- |
| `sign-in-core` | Portable sign-in rules, contracts, the SQLite schema and `drizzle/` migrations, the zero-SSR pages, and the `./better-auth` subpath | Node, Cloudflare, SQLite drivers or host packages (README; `portal-architecture` audit, U23) |
| `sign-in-platform-web` | The Web API clock, identifier and crypto adapters (`createWebSignInCapabilities`) | Sign-in rules |
| `sign-in-host-cloudflare`, `sign-in-host-node` | Runtime adapters: bindings, listener, startup guards | Sign-in decisions that the other host would not share |
| `app-host-cloudflare` | Stateless split-origin `app.` Worker: confidential web OAuth/PKCE, `__Host-` AEAD cookies, CSRF wall, Service-Binding BFF and compose forwarding | D1 or Durable Object bindings, cached authorization decisions, or deployment-specific secrets in Git |
| `sign-in-owner-cli` | The owner CLI | A server-side rule |
| `sign-in-test-support` (private) | Harnesses, fixtures and host and Hegel suites | Production imports |
| `switchboard-ui` (Layer 1), `switchboard-genui` (Layer 2), `switchboard-auth-ui` (Layer 3A, presentation only) | Design system, generative UI, auth and approvals views | The dependencies forbidden by `ui-architecture-gates.unit.test.ts` (below) |
| `switchboard-ui-demo` (private) | The prototype app and its demo state | Being imported by a production package |
| `agent-portal-sdk` | Portable contracts (`src/portable-contracts/`), the source of the generated Python contracts | Hand-maintained duplicates in Python |
| `config-contracts` | Config compiler and Zod schemas (`src/oauth-config-examples.integration.test.ts`) | Runtime host bindings |
| `tool-access`, `tool-engine`, `tool-host-core`, `tool-host-node`, `tool-host-cloudflare` | Tool dispatch and the hosted MCP proxy with injected ports | Packed-closure regressions (`scripts/verify-tool-*-closure.ts`) |
| `tool-access-ui` (legacy) | Legacy React admin panel and its injected view port (`packages/tool-access-ui/README.md`) | Host, credential, storage or authorization work; being imported by new UI layers (`switchboard-ui`, `switchboard-genui`, `switchboard-auth-ui`, `oauth-approval-ui`, enforced by `ui-architecture-gates.unit.test.ts`) |
| `oauth-broker`, `oauth-broker-contracts`, `oauth-approval-ui` | The OAuth broker, its contracts and the approval UI | `hono/jsx`, `react-dom/server`, `node:fs` or the legacy `tool-access-ui` in `oauth-approval-ui` |

Check:

- **Agreement-gated changes.** Changes to a tsconfig, Python tooling, public contracts, persisted formats or ownership need explicit agreement (monorepo rules). A new runtime dependency needs maintainer review (AGENTS.md "Boundaries"). Point to the agreement, or raise the finding.
- **Upgrades keep existing data.** Per AGENTS.md ("Upgrades And Existing Data"), every new `packages/sign-in-core/drizzle/` migration must preserve existing rows (never drop, hide, or lock them out unless the owner approved that exact removal beforehand), never edit a shipped migration, and prove the upgrade on a filled store matching the last production release. Data from 0.1.125 is not read or migrated. Breaking existing-data preservation is Blocking.

## 2. `pnpm check`: all 12 gates

`scripts/run-check-gate.ts` runs three phases in order, and the run stops after any phase that has a failure:

1. `build`
2. `cli-architecture`, `package-versions`, `zod-version`, `test-taxonomy`, `portal-architecture`, `portal-exports` (`--packed-access --packed-engine --packed-host-node`), `portal-contracts` (`--check-clean`), `lint`, `format`
3. `type-aware-lint`, `typecheck`

A valid report shows `check gate: 12 passed, 0 failed`. Fewer than 12 total gates reported (`passed + failed < 12`) means a phase never ran (for example, `11 passed, 1 failed` ran all three phases). The gates do not run the unit, integration, host or Python lanes; those are separate commands in AGENTS.md.

Gaps the gates leave:

- `.oxlintrc.json` sets `typescript/no-explicit-any` and `typescript/no-non-null-assertion` to `error`. The `typescript/no-unsafe-*` rules are only `warn`, and test files turn `typescript/no-unsafe-type-assertion` off. A green lint therefore does not prove there are no unchecked casts. Read the diff for `as`.
- A new `overrides` entry, or a rule level relaxed in `.oxlintrc.json`, is a suppression by configuration. It is a finding unless it was agreed.

## 3. Zero-SSR pages and CSP parity

- **Static shell only.** `pageDocument` (`packages/sign-in-core/src/pages/page-document.tsx`) emits a static shell, escaped bootstrap JSON and nonce'd module scripts. Nothing in `src/pages` imports `react-dom/server`, `sonner` or the legacy UI packages, or writes literal `data-sb-frame` / `data-sb-view` markers. `ui-architecture-gates.unit.test.ts` scans for these and plants a forged marker to prove the scanner can fail.
- **The CSP comes from one function.** `pageContentSecurityPolicy(nonce, challenge, centralWebSocketOrigin)`:
  - starts from `default-src 'none'` with a `script-src 'nonce-…'` source;
  - adds `https://challenges.cloudflare.com` to `script-src`, `connect-src` and `frame-src` only when `challenge === 'turnstile'`; every other page frames only `blob:`;
  - adds the one exact `centralWebSocketOrigin` to `connect-src`, and only for a page whose island dials Central's person link;
  - keeps `base-uri 'none'`, `form-action 'self'` and `frame-ancestors 'none'`.

  Any of these is Blocking for `pageDocument`-served pages: a wildcard source, `'unsafe-inline'`, a Turnstile origin on a signed-in page, a second CSP built by hand, or a `centralWebSocketOrigin` that is not the schema-checked origin (the app Worker's plain-text `/signed-out` CSP is governed by `references/dual-host-and-auth.md` §4). The origin must be `wss://`, or `ws://` on loopback only.
- **Parity.** Both hosts serve the same `pageDocument` headers (`cache-control: no-store`, `referrer-policy: no-referrer`, `x-content-type-options: nosniff`) and equivalent scrubbed `Server-Timing` headers (`cold`, `setup`, `handler`, `total`) on HTML documents and `/ws/web-token` mint responses (`packages/sign-in-host-cloudflare/src/worker-request-observability.ts`, `packages/sign-in-host-node/src/node-request-observability.ts`, skipping `/assets/*` and preserving multi-value `Set-Cookie`). A host that adds or rewrites a page header without parity on the other host is a parity finding. Deployed CSP still needs separate observation; see `verify-auth`'s staging reference.

## 4. Approvals/R14 isolation and the UI layer gates

[`ui-architecture-gates.unit.test.ts`](../../../../packages/switchboard-auth-ui/src/ui-architecture-gates.unit.test.ts) enforces these, and its Layer 1, 2 and 3A checks also reject the legacy `@json-render/` literal:

- **Layer 1 (`switchboard-ui`).** No `switchboard-genui`, `switchboard-auth-ui`, `sign-in-core`, `oauth-approval-ui`, `@better-auth`, `sonner`, `input-otp` or legacy `tool-access-ui`.
- **Layer 2 (`switchboard-genui`).** No `switchboard-auth-ui`, `sign-in-core`, `@agent-collaboration/tool-host-`, `@better-auth` or legacy `tool-access-ui`.
- **Layer 3A (`switchboard-auth-ui`).** No `@agent-collaboration/tool-access-ui`, `@better-auth-ui/react`, `better-auth`, `@agent-collaboration/sign-in-core`, `fetch(`, `XMLHttpRequest`, `localStorage` or `document.cookie`, no hardcoded relative JSX `href="/..."` or `action="/..."` literals or template expressions (`findHardcodedRelativeHrefViolations`), and `@xyflow/react` / `@agent-collaboration/switchboard-ui/topology` remain transitively isolated behind the dedicated `./machines-topology` subpath (`findTopologyIsolationViolations`, covering source and built `.js`/`.d.ts` outputs across all other `tsdown.config.ts` entries). Data arrives through props only.
- **`oauth-approval-ui` Zero-SSR & legacy copy.** No `@agent-collaboration/tool-access-ui`, `hono/jsx`, `react-dom/server` or `node:fs` in code, and no legacy copy `Hermes` or `household administrator` anywhere in source (including comments).
- **`@shadcn/lint`.** Every `shadcn/*` rule in the `.oxlintrc.json` UI override is `error` on every scope in `REQUIRED_SHADCN_SCOPES`. The rule list and scopes are owned by `.oxlintrc.json` and the `enforces @shadcn/lint drift rules as errors` case in `ui-architecture-gates.unit.test.ts`; read them there rather than trusting a count here.
- **R14.** `packages/sign-in-core/src` forbids `/api/approvals` relays, `ENABLE_M2_APPROVALS`, and any match for `/\b(?:ENABLE_|FEATURE_|FLAG_)?M2_APPROVALS(?:_[A-Z0-9]+)?\b|\bm2Approvals(?:Enabled|Flag|Feature)\b/u` everywhere (the `\b` word boundaries matter — for example, `MY_M2_APPROVALS_DRAFT` does not match — and `m2Approvals` matches only the exact suffixes `Enabled`, `Flag`, `Feature`). Outside the three Release 1 Live Browser `/approvals` modules, none of the M2 approvals tokens (`M2ApprovalsInboxView`, `m2DecideCallRequest`, `providerApproval`, `providerQuestion`, `unprovenCall`, `ProviderApprovalCard`, `ProviderQuestionCard`, `UnprovenCallCard`) may appear. Inside those three modules, only exact per-file tokens are allowed: `person-link/person-approval-wire.ts` (`providerApproval`, `providerQuestion`, `unprovenCall`), `pages/islands/person-approvals-calls.ts` (those three plus `m2DecideCallRequest`), and `pages/islands/live-approvals-view.tsx` (`M2ApprovalsInboxView`, `m2DecideCallRequest`).

What the gates cannot see:

- They are source-text checks. A dynamic `import(...)` containing a forbidden literal still fails the applicable text gate, whereas a token split across strings, a re-export through another package, or code placed in excluded `.test.` / `-test-harness.` files evades it (and comment stripping varies by layer).
- Read the import graph of the changed files yourself. Gate evasion is Blocking even when the gate is green.
- Changing the gate's token lists or scopes is a contract change and needs the owner's agreement.

## 4a. Settled design system and Layer 1 controls

The owner-settled design system `UI-C1`–`UI-C4` shipped in #143 and #144; #156 moved search and select into Layer 1.

**`UI-DS-TOKENS`**

- **Trigger:** A diff edits `packages/switchboard-ui/src/tokens/semantic-tones.ts`, adds or changes a `Badge` `variant`, or gives a status, role or workspace label a new color.
- **Check:** Status color comes from the six `SEMANTIC_TONES` (`neutral`, `info`, `positive`, `warning`, `destructive`, `composer`), each kept to its one meaning (`UI-C1`). A seventh tone, or one tone reused for a second meaning, is a design-system change that needs the owner.
- **Source:** `semantic-tones.ts`; `ui/badge.tsx` (its variants are `semanticBadgeToneClasses`); the static AST gate `packages/switchboard-auth-ui/src/ui-semantic-color-and-safety-gates.unit.test.ts`, which rejects `accent` badges, `positive` pressed toggles and hand-made success alerts across `switchboard-ui`, `switchboard-auth-ui`, `switchboard-genui`, `oauth-approval-ui`, `switchboard-ui-demo` and `sign-in-core/src/pages`; `UI-C1` in #143 and #144.
- **Insufficient:** Typecheck, `@shadcn/lint` and the AST gate prove a valid token is used and the known misuses are absent, not that a tone means the right thing. Read the meaning in the frames ([ui-taste-review.md](ui-taste-review.md) dimension 3).
- **Retire:** When a test binds each domain state to its tone, or the owner replaces `UI-C1`.

**`UI-CONFIRM-TIERS`**

- **Trigger:** A diff adds or changes a destructive or irreversible action, calls `window.confirm`, or edits `ui/destructive-confirm-dialog.tsx` or an `ArmedActionButton` caller.
- **Check:** An irreversible action arms first, then confirms in `DestructiveConfirmDialog`, which names the target, the consequence and whether it can be undone. No `window.confirm`. A confirmed action cannot fire twice.
- **Source:** `packages/switchboard-ui/src/ui/destructive-confirm-dialog.tsx`; the static AST gate `packages/switchboard-auth-ui/src/ui-semantic-color-and-safety-gates.unit.test.ts`, which already rejects global `confirm` calls (`window.confirm`, `globalThis.confirm`, unbound `confirm`) across the six UI scopes and flags `DestructiveConfirmDialog` / `ConfirmedDestructiveButton` uses with empty consequences or reversibility copy outside `switchboard-ui`; `UI-C1`–`UI-C4` in #143 and #144.
- **Insufficient:** The static gate alone, or a single-click component test. The gate proves the dialog is used with filled copy, not how the caller behaves; require the double-activation and keyboard (Enter) bypass cases for the changed caller.
- **Retire:** When every destructive caller has a double-fire and Enter-bypass test; the static `confirm` and copy checks already live in `ui-semantic-color-and-safety-gates.unit.test.ts`.

**`UI-SHARED-CONTROLS`**

- **Trigger:** A diff adds a raw `<input>` used for search, a raw `<select>`, a bespoke pressed toggle or a bespoke armed button outside `packages/switchboard-ui/src/ui/`, or edits `ui/search-input.tsx`, `ui/select.tsx` or `ui/toggle-chip.tsx`.
- **Check:** Use Layer 1 `SearchInput`, `Select`, `ToggleChip` and `ArmedActionButton`. Keep their compact `text-sm` (14 px) scale and phone size tokens (`h-phone-input`, `h-phone-control`). A new look is a new Layer 1 variant, never a consumer `className`.
- **Source:** `packages/switchboard-ui/src/ui/{search-input,select,toggle-chip}.tsx`; #156 (supersedes #147's 16 px phone-input rule); the `shadcn/no-restyle` contracts in `.oxlintrc.json`.
- **Insufficient:** A green lint. `shadcn/no-restyle` checks design-system components, not raw HTML controls, so read the JSX.
- **Retire:** When a gate rejects raw form controls outside Layer 1.

## 4b. React effect ban, `PersonLinkStore`, TanStack Query and Router, bundle budgets

**`UI-EFFECT-BAN`** (`V7`)

- **Trigger:** A diff under `packages/sign-in-core/src/pages/**`, `packages/switchboard-ui/src/**` or `packages/switchboard-auth-ui/src/**` adds `useEffect`, `useLayoutEffect` or `useInsertionEffect` in any form, adds a default or namespace `react` import, or edits the effect-ban override or its exception list in `.oxlintrc.json`.
- **Check:** No new effect hooks. Lifecycle belongs to Router loaders or events, TanStack Query, `useSyncExternalStore`, event handlers or React 19 ref cleanups. The Layer 1/3A exception list only shrinks, and the effect-ban override stays after the `@shadcn/lint` override.
- **Source:** `.oxlintrc.json` (effect-ban override and exception list); `ui-architecture-gates.unit.test.ts`; [verify-auth V7](../../verify-auth/references/signed-in-spa-shell.md#effect-ban-and-architecture-gates-v7).
- **Insufficient:** A green lint after a file was added to the exception list; that is a suppression by configuration (§2). The allowlist-ratchet case in `ui-architecture-gates.unit.test.ts` must pass unchanged.
- **Retire:** Only when the owner retires `V7`. Emptying the exception list retires the list, not the ban.

**`UI-TANSTACK-OWNERSHIP`**

- **Trigger:** A diff opens a WebSocket, creates a Query client, adds or edits a `queryOptions`/mutation factory, `useQuery`/`useInfiniteQuery` observer, refusal handler or invalidation, adds `fetch(` or a `@tanstack/react-router` import outside `packages/sign-in-core/src/pages/**`, or changes Router `defaultPreload` / `validateSearch`.
- **Check:** One app-scoped `PersonLinkStore`, read through `useSyncExternalStore`, owns the single `/ws/web` socket across signed-in routes (adopting the nonce'd Preboot `2a` `__switchboardPrebootPersonLink` handoff on `/approvals`, `/organization-admin`, and `/machines` documents only). Central reads and mutations go through the TanStack Query v5 factories in `person-link-query-factories.ts` (or `connection.checked` where the island component itself owns the `useQuery`/`useInfiniteQuery` observer): `retry: false`, `networkMode: 'always'`, `refetchOnWindowFocus: false` and `refetchOnReconnect: false`, a closed `PersonLinkQueryError` union, query keys without `operationId` or `correlationId`, narrow `refetchType: 'none'` invalidation, synchronous cache eviction (`evictProtectedReads`) on `notPermitted`, `authorityLapsed`, `sessionProofNotAccepted`, and `secondFactorRequired` (including while a step-up prompt is pending via `person-link-store.ts`), and `createQueryLink.refuse` pending-read revocation on `notPermitted`, `authorityLapsed`, `sessionProofNotAccepted`, and standalone `sendOnce` `secondFactorRequired` (concurrent revocation of a second in-flight read during a `call()` confirmation prompt remains an explicitly named open coverage boundary until observed). `/approvals` (`live-approvals-view.tsx`, Option A lazy `Decided` tab on inbox loads, keeping D118 `readPersonApproval` first on `/approvals/<id>`, and showing unavailable on failed Refresh) and `/machines` (`machines-island.tsx`, `useInfiniteQuery` + `useTransition` List→Map, showing unavailable on failed Refresh) read reactively over that same shared `PersonLinkStore` connection without opening a second socket. Code-based TanStack Router stays in `sign-in-core/src/pages/**` with `defaultPreload: false` (never calling `router.preloadRoute` on hover so live admission stays live) and route `validateSearch`; Layer 1 and Layer 3A take neither router nor `fetch`.
- **Source:** `packages/sign-in-core/src/pages/islands/person-link-query-factories.ts`; `person-link-store.unit.test.ts` (`V4`) and `person-link-query-factories.unit.test.ts` (`V5`) in the same directory; `live-approvals-view.tsx`, `machines-island.tsx`, `signed-in-app-factory.ts` and `signed-in-route-search.ts`; the router and `fetch` scan in `ui-architecture-gates.unit.test.ts`; [verify-auth V3–V5](../../verify-auth/references/signed-in-spa-shell.md#person-link-persistence-and-query-layer-v3-v4-v5).
- **Insufficient:** A unit test with a stubbed socket cannot show single-socket reuse across routes, and a happy-path read test cannot prove refusal eviction or failed-refresh honesty. Require `signed-in-person-link-persistence.host.e2e.test.ts` (`V3`) on both hosts (`mintCount === 1`, `wsOpenCount === 1`), `live-browser-approvals.host.e2e.test.ts` (self-parameterized both hosts) for D118 wire order, `person-link-query-factories.unit.test.ts` / `person-link-store.unit.test.ts` refusal eviction checks, and failed-refresh tests on `/approvals`, session approvals, and `/machines`.
- **Retire:** When the owner changes the signed-in data-layer decision.

**`UI-SUSPENSE-PRELOAD`**

- **Trigger:** A diff adds or edits `React.lazy`, `lazyChunk`, `<Suspense>`, `ChunkErrorBoundary`, `startTransition` / `useTransition`, hover/intent preloading (`preloadRouteChunks`, `prefetchWorkspaceBoards`), or idle warm-up in `packages/sign-in-core/src/pages/**`, `packages/switchboard-ui/src/**`, or `packages/switchboard-auth-ui/src/**`.
- **Check:** Every `lazy` / `lazyChunk` render sits inside `<ChunkErrorBoundary>` (with retry reset) and a non-null `<Suspense>` fallback (never `fallback={null}` or an unwrapped bare `lazy` component). Initial route entry joins the bootstrap loader to the preloaded initial route module promise so cold loads produce zero Suspense skeleton flash. Navigation hover preloading warms only lightweight route/tab entry code (for Workspaces navigation, the route entry, tabs module, and `workspace-boards-tab`) and NEVER speculatively loads Markdown/TipTap composer chunks or triggers route-admission RPCs — distinct from direct reply/compose control hover (`workspace-boards-tab.tsx`, `live-compose-nudge.tsx`), which intentionally warms the Markdown composer. Use `startTransition` / `useTransition` only for transitions that may suspend (never wrapping non-suspending Base UI `keepMounted` tab hides).
- **Source:** `AGENTS.md` (craft & explicit boundaries); `packages/switchboard-ui/src/primitives/chunk-error-boundary.tsx` (`chunk-error-boundary.unit.test.ts`); `packages/sign-in-core/src/pages/islands/signed-in-app-factory.ts` (`signed-in-app-factory.unit.test.ts`); `packages/sign-in-core/src/pages/islands/organization-workspaces-tabs.tsx`; `packages/sign-in-core/src/pages/islands/machines-island.tsx` (`machines-island.unit.test.ts`).
- **Insufficient:** Static typecheck or jsdom render without verifying failed-chunk retry (`chunk-error-boundary.unit.test.ts`), navigation-hover vs reply-hover boundaries (`signed-in-app-factory.unit.test.ts`), and settled rendered appearance (`01-before` frames). Because `01-before` frames are captured after route readiness, font loading, and four animation frames (`ui-taste-runner.ts`), settled frames alone cannot prove zero transient cold-start flash: a zero-flash claim requires evidence covering the interval from navigation through first ready content on both engines (or must be recorded as unverified when only settled frames exist; the bootstrap loader join in `signed-in-app-factory.ts` supports a source check only).
- **Retire:** Only when required static and browser gates enforce all of: `<ChunkErrorBoundary>` + retry on every lazy boundary, non-null `<Suspense>`, live admission with zero navigation-hover composer speculation, `startTransition` safety, and zero cold-boot flash.

**`UI-BUNDLE-BUDGETS`**

- **Trigger:** A diff adds a static import to a route island or entry, moves a lazy boundary, changes `tsdown.island.config.ts` or a modulepreload set, or edits a ceiling in `packages/sign-in-core/src/pages/island-lazy-markdown-chunks.unit.test.ts` or `packages/sign-in-test-support/src/page-performance.host.e2e.test.ts`.
- **Check:** Decoded and transfer bytes are different measures; never compare one with the other. Decoded first-load JavaScript per signed-in route is `<= 820_000` bytes across `< 50` (`<= 49`) static files (ceremony `<= 620_000`, device `<= 825_000`) with exact preload sets in `island-lazy-markdown-chunks.unit.test.ts`. Runtime cold-load assertions in `page-performance.host.e2e.test.ts` enforce `jsDecodedBytes <= 820_000` and `jsRequestCount <= 52` on all non-`/sign-in` routes (the five SPA routes plus `/device`), and `jsTransferBytes < 1_000_000` (`jsTransferCeiling`) on all seven routes. Detail drawer, composer, TipTap, topology, `DropdownMenu`, `Drawer`, `ProviderQuestionCard`, and `SessionJoinApprovalCard` stay out of first load (checked by static tests); also inspect imports directly for deferred `IconTooltip` popup (`packages/switchboard-ui/src/ui/icon-tooltip.tsx`) and `ceremony` transport isolation (`tsdown.island.config.ts`), which are not covered by a dedicated static-exclusion assertion. Byte-identical Lucide license dedup in `tsdown.island.config.ts` must preserve every distinct license notice per delivered chunk.
- **Source:** The two tests above and `packages/sign-in-core/tsdown.island.config.ts` (they own the literals); [verify-auth page performance](../../verify-auth/references/page-performance.md).
- **Insufficient:** A byte figure without its measure (decoded or transfer), host and commit. Raising a ceiling in the same diff is a budget change that needs the owner.
- **Retire:** When the owner changes the budgets; the tests stay the owners of the numbers.

## 5. No mock data standing in for an API error

- **Layer 3A stays dumb.** Approval and auth views render what the caller passes. Each view takes a discriminated `kind` and handles it exhaustively; `m2-approvals-inbox-view.tsx` throws on an unhandled request kind.
- **Unavailable is not empty.** The caller that owns the data must keep "unavailable" apart from "empty". `sign-in-core` stores return `store-unavailable` separately from an absent value (README), and island ports return refused or `not-opened` (`pages/islands/organization-admin-calls.ts`). Rendering a failed or refused read as the empty state ("No pending approvals"), as cached data or as fixture data is Blocking.
- **Fixtures stay in test and demo code.** Fixture data lives in `packages/sign-in-test-support/src/test-fixtures/` (for example `m2-approvals-fixture-app.tsx`) and in `packages/switchboard-ui-demo/src/prototype-state.ts`. A production package importing either, or a runtime `if (!data) return fixtures` fallback, is Blocking.
- **Contract literals are fixed.** A view or schema change must not quietly rename a public protocol literal (AGENTS.md "Boundaries"). `approval-schema.ts` holds the approvals vocabulary; a change there needs the matching producer contract.

### Sensitive data in Composer and Approvals

Trace approval cards, raw `title` and command text through `composer-proxy` to the serialized outbound model request. Require a unique sentinel in each real production field and verify the input reaches the projection. Check the complete emitted payload for absence, then deliberately bypass the projection to show the test fails. A sentinel in an unused `subject` or a word also present in `actionLabel` cannot isolate a leak.

## 5a. Cmd+K focus, grounding and evals

**`UI-CMDK-CONTRACT`**

- **Trigger:** A diff touches the Cmd+K trigger, the lazy Agent Surface host or its mount and preload, command intents or destinations, approval grounding (`approvalSummaryList`, `visibleItems`), `clarifyChoices`, or the `composer-proxy` prompt, schema or grounding.
- **Check:** First activation, from the button tap and from the keyboard shortcut, puts keyboard focus in the input at once; typing and Enter work before the lazy host settles; Escape folds the surface and returns focus cleanly. Answers about approvals use browser-local data with explicit loading and unavailable states and never invent `"0 pending"`. `/machines` stays a destination, and `clarifyChoices` turns are clickable. Approval content crossing the compose boundary follows "Sensitive data in Composer and Approvals" above.
- **Source:** [verify-auth agent surface](../../verify-auth/references/agent-surface.md) (detail drawer, grounding, `/machines`, `clarifyChoices`); the `machines` and `security` journeys in [`ui-taste-and-flow.md`](../../verify-auth/references/ui-taste-and-flow.md); #151, #152 and #156.
- **Insufficient:** A Playwright `Control+k` press alone; it covers neither the button-tap path nor a physical iOS keyboard. A scripted SSE provider cannot show intent accuracy: a prompt, schema or grounding change needs the live intent eval set introduced in #151 (32 intents) or a named gap.
- **Retire:** When a host suite asserts focus on both activation paths and the intent eval runs as a required gate.

## 5b. Approvals truthfulness and populated cold load

**`UI-APPROVALS-HONESTY`**

- **Trigger:** A diff touches approval queue rows, the approval reader or its decided-card grace, session approvals (`sessionAdmission`), step-up action copy, or `packages/sign-in-core/src/pages/islands/approval-step-up-freshness.ts`.
- **Check:** Action copy follows `resolveSessionActionStepUpMode`: `immediate`, `armed-confirm` (step-up fresh, so no passkey prompt) or `armed-passkey` (absent, stale or lapsed). `sessionAdmission` rows show a short, untruncated Session ID. Expiry reads as time left, never an age-like bare duration. In the workbench queue (`ApprovalsWorkbenchPanel`), Waiting lists only waiting requests; decided-reader grace is never queue membership (`M2ApprovalsInboxView` Waiting-tab grace via `use-decided-approval-grace.ts` is the documented legacy exception).
- **Source:** `approval-step-up-freshness.ts`; `REVIEW.md` "Sensitive data and UI state"; #156 and #157.
- **Insufficient:** A text assertion in one freshness state. Require fresh and stale frames or cases, and a queue check after a decision.
- **Retire:** When browser tests assert the copy for all three modes and Waiting membership after a decision.

**`UI-APPROVALS-COLDLOAD`**

- **Trigger:** A diff changes `/approvals` route imports, preloads, Preboot `2a` (`__switchboardPrebootPersonLink`), the `/ws/web` token mint or connect, the first queue render, Option A lazy `Decided` tab, `page-performance-observation.ts`, or `page-performance.host.e2e.test.ts`.
- **Check:** `page-performance.host.e2e.test.ts` passes on BOTH `cloudflare` and `node` (all seven desktop routes), plus `measures populated /approvals cold-load paint and TTUI under mobile WAN throttling` (Cloudflare leg; skipped when `SIGN_IN_TEST_HOST=node`):
  - **All seven desktop routes (both hosts):** `firstContentfulPaintMs`, `cumulativeLayoutShift`, `serverTimingTotalMs`, `serverTimingColdStart`, and `timeToUsefulInteractionMs` are non-null, `modulePreloadCount > 0`, `duplicateJsRequestCount === 0`, `jsTransferBytes < 1_000_000`; on all non-`/sign-in` routes, `jsRequestCount <= 52` and `jsDecodedBytes <= 820_000`; on `/approvals` and `/organization-admin`, one token mint and one WebSocket connect (`wsDialStartOffsetMs !== null`, `wsOpenOffsetMs !== null`), and on `/approvals`, `shellMountedMs !== null` and `approvalsWaitingMs !== null`.
  - **Desktop Preboot check:** `page-performance.host.e2e.test.ts` asserts `wsMintStartOffsetMs < shellMountedMs` on `/approvals`, `/organization-admin`, and `/machines` whenever both marks are non-null; because `/machines` does not independently require non-null shell/mint marks in the automated check, inspect the report JSON to confirm non-null marks and actual ordering on each route/host (or record any gap).
  - **Populated Mobile WAN `/approvals` (Cloudflare only):** additionally requires non-null `largestContentfulPaintMs`, non-null `wsDialStartOffsetMs` and `shellMountedMs`, and `wsDialStartOffsetMs < shellMountedMs`.
- **Source:** `packages/sign-in-test-support/src/page-performance.host.e2e.test.ts`; `packages/sign-in-test-support/src/test-fixtures/page-performance-observation.ts`; [verify-auth page performance](../../verify-auth/references/page-performance.md); #157.
- **Insufficient:** An empty-queue run, the Node leg for the Mobile WAN case, missing `Server-Timing` on either host, uninspected null marks on `/machines`, or local loopback timings offered as hosted edge latency.
- **Retire:** When the owner changes the `/approvals` cold-load targets.

## 6. Strict TypeScript and Zod

These come from `.cursor/rules/ts-rules.md` and AGENTS.md "Standards":

- No `any`, no unchecked `as`, no non-null `!`, and no new `oxlint-disable` or `@ts-expect-error` added to pass a check. Prefer `satisfies`.
- Explicit parameter and return types. Use an interface or props object for more than three parameters. `readonly` for data that does not change.
- Boundary types come from Zod schemas (`z.infer`, `.pick`, `.omit`, `.extend`). Parse at the boundary with `safeParse` and map a failure to the documented refusal. Never pass unparsed input inward.
- Use discriminated unions for outcomes. The result style `{ kind: ... }` is the house idiom; for example, `AtomicRunOutcome` and the `StartNodeSignInHostResult` union in `sign-in-node-host.ts`.
- `check:zod` (`scripts/check-zod-version.ts`) bans `zod@3.x` resolution in `pnpm-lock.yaml` and bans `zod-to-json-schema` imports/dependencies (use `z.toJSONSchema()`); it does not assert an exact `4.4.3` pin. Workspace manifests currently declare `4.4.3` or `^4.4.3`, and `packages/sign-in-core/package.json` declares `"provider-zod": "npm:zod@4.6.5"`, whose imports stay limited to the Better Auth device field declarations (`scripts/provider-zod-boundary.unit.test.ts`).
- Descriptive file and folder names (no `util.ts` or `helpers.ts`). Keep existing import aliases (`#sign-in-core/...`) and test placement.

## 7. Portal contracts and the Python SDK boundary

- **One source for the Python contracts.** `python/agent-vm-agent-portal-sdk/src/agent_vm_agent_portal_sdk/contracts.py` and `packages/agent-portal-sdk/portable-contract-schema-manifest.json` are generated by `pnpm generate:portal-contracts` from `packages/agent-portal-sdk/src/portable-contracts/` and `scripts/templates/portal-contracts/contracts.py.template`. A hand edit to either generated file is Blocking; `portal-contracts --check-clean` detects drift.
- **Parity is proven in Python.** A changed portable contract needs `pnpm python:test:host`, which includes `tests/test_contract_parity.py`, and the regenerated artifacts in the same diff.
- **The workspace shape is fixed.** `python/agent-vm-agent-portal-sdk` is the only package under `python/`. The workspace pulls in every `python/*` member (`pyproject.toml`), so a new directory there is a new package root and needs agreement (monorepo rules). New Python dependencies need maintainer review, and `uv.lock` must change with them (`pnpm python:sync` uses `--locked`).
- **Python checks.** `pnpm python:fmt:check`, `pnpm python:lint` (ruff), `pnpm python:typecheck` (`ty`, all rules `error`), and `pnpm python:test:host`.
- **Versions move together.** Publishable npm packages and the Python package share one version (`scripts/check-package-version-sync.sh`). A version bump in one place only fails `package-versions`.
