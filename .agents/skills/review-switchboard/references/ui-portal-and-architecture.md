# UI, portal, and architecture

Load this reference at `<policy-revision>` for `packages/sign-in-core/src/pages/**`, `packages/switchboard-ui/**`, `packages/switchboard-genui/**`, `packages/switchboard-auth-ui/**`, `packages/switchboard-ui-demo/**`, `packages/oauth-approval-ui/**`, `packages/tool-access-ui/**`, `packages/composer-proxy/**`, `packages/agent-portal-sdk/**`, `packages/config-contracts/**`, `packages/tool-*/**`, `packages/oauth-*/**`, `tests/**`, or workspace manifests/tsconfigs.

For rendered visual changes, also load [ui-taste-review.md](ui-taste-review.md).

## 1. Package ownership and existing data

Keep responsibilities in their owning packages (`AGENTS.md`, `.cursor/rules/monorepo-rules.md`): `sign-in-core` stays host-independent; `sign-in-platform-web` supplies Web capabilities; `sign-in-host-*` are runtime adapters; `app-host-cloudflare` is stateless; `sign-in-owner-cli` holds no server rules; `switchboard-ui` (Layer 1), `switchboard-genui` (Layer 2), and `switchboard-auth-ui` (Layer 3A, presentation-only) obey directional layer gates; private `switchboard-ui-demo` and `sign-in-test-support` are never imported by production packages; `tool-*` preserve packed closures (`portal-exports` gate); `agent-portal-sdk` owns generated `portable-contract-schema-manifest.json` (`portal-contracts` gate — never hand-edit); `oauth-approval-ui` stays zero-SSR without legacy `tool-access-ui`.

- **Agreement-gated changes.** Changes to tsconfig, public contracts, persisted formats, or package ownership need explicit agreement; new runtime dependencies need maintainer review (`AGENTS.md`).
- **Upgrades keep existing data (Blocking).** Every `packages/sign-in-core/drizzle/` migration preserves existing rows unless removal was owner-approved beforehand, never edits shipped migrations, and is proven on a filled store matching the last production release (`AGENTS.md`).

## 2. Static check gaps (beyond required `check` CI gate)

Required `check` CI gate runs `pnpm check` (all 12 gates in `scripts/run-check-gate.ts`). Two things static lint cannot catch on its own:

- `typescript/no-unsafe-*` are `warn` (and `no-unsafe-type-assertion` is off in tests), so inspect diffs for unchecked `as` casts.
- Any new `overrides` entry or relaxed rule in `.oxlintrc.json` is a suppression by configuration unless agreed.

## 3. Zero-SSR pages and CSP parity

- **Static shell only.** `pageDocument` (`packages/sign-in-core/src/pages/page-document.tsx`) emits a static shell, escaped bootstrap JSON, and nonce'd scripts without `react-dom/server` or legacy UI imports.
- **Single CSP owner (Blocking).** Every `pageDocument` CSP comes from `pageContentSecurityPolicy(nonce, challenge, centralWebSocketOrigin)` (`default-src 'none'`, nonce'd `script-src`, `https://challenges.cloudflare.com` only when `challenge === 'turnstile'`, exact schema-checked `centralWebSocketOrigin` only on person-link pages, `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'`). Reject wildcards, `'unsafe-inline'`, or hand-built second CSPs.
- **Host header parity.** Cloudflare and Node serve identical `pageDocument` security headers (`no-store`, `no-referrer`, `nosniff`) and equivalent scrubbed `Server-Timing`.

## 4. UI layer gates and Approvals/R14 isolation

[`ui-architecture-gates.unit.test.ts`](../../../../packages/switchboard-auth-ui/src/ui-architecture-gates.unit.test.ts) enforces Layer 1/2/3A forbidden imports, `switchboard-auth-ui` props-only presentation (no `fetch(`, router, storage, hardcoded relative JSX `href="/..."`, or non-`./machines-topology` `@xyflow/react` leakage), `oauth-approval-ui` zero-SSR/legacy copy, `@shadcn/lint` error enforcement, and `sign-in-core` R14 isolation. Because these are source-text checks, inspect the real import graph for evasion (split strings, re-exports, or unagreed gate-list edits — Blocking).

## 4a. Settled design system and Layer 1 controls

- **Handle:** `UI-DS-TOKENS`
  - **Trigger:** Editing `packages/switchboard-ui/src/tokens/semantic-tones.ts`, adding/changing a `Badge` variant, or assigning a new status/role/workspace color.
  - **Check:** Use only the six `SEMANTIC_TONES` (`neutral`, `info`, `positive`, `warning`, `destructive`, `composer`), one meaning each (`UI-C1`). A seventh tone or repurposed meaning needs owner approval.
  - **Source:** `semantic-tones.ts`, `ui-semantic-color-and-safety-gates.unit.test.ts`, `UI-C1` (#143/#144).
  - **Insufficient:** Static gates alone; confirm visual meaning in rendered frames.
  - **Retire:** When domain-state-to-tone bindings are test-enforced or the owner replaces `UI-C1`.

- **Handle:** `UI-CONFIRM-TIERS`
  - **Trigger:** Adding/changing a destructive or irreversible action, calling `window.confirm`, or editing `destructive-confirm-dialog.tsx` or an `ArmedActionButton` caller.
  - **Check:** Arm first, then confirm in `DestructiveConfirmDialog` naming target, consequence, and reversibility; no `window.confirm`; confirmed actions cannot fire twice.
  - **Source:** `destructive-confirm-dialog.tsx`, `ui-semantic-color-and-safety-gates.unit.test.ts`, `UI-C1`–`UI-C4` (#143/#144).
  - **Insufficient:** Static check or single-click test alone; check double-activation and Enter-bypass behavior on changed callers.
  - **Retire:** When every destructive caller has automated double-fire and Enter-bypass tests.

- **Handle:** `UI-SHARED-CONTROLS`
  - **Trigger:** Adding a raw search `<input>`, raw `<select>`, bespoke pressed toggle, or bespoke armed button outside `packages/switchboard-ui/src/ui/`, or editing `search-input.tsx`, `select.tsx`, or `toggle-chip.tsx`.
  - **Check:** Use Layer 1 `SearchInput`, `Select`, `ToggleChip`, and `ArmedActionButton` at compact `text-sm` (`14px`) scale with phone size tokens (`h-phone-input`, `h-phone-control`). Add variants in Layer 1, never consumer `className` restyling.
  - **Source:** `packages/switchboard-ui/src/ui/{search-input,select,toggle-chip}.tsx`, #156, `shadcn/no-restyle`.
  - **Insufficient:** Green lint alone (doesn't flag raw HTML elements).
  - **Retire:** When a gate rejects raw form controls outside Layer 1.

## 4b. React effect ban, `PersonLinkStore`, TanStack, and bundle budgets

- **Handle:** `UI-EFFECT-BAN` (`V7`)
  - **Trigger:** Adding `useEffect`/`useLayoutEffect`/`useInsertionEffect` or default/namespace `react` import under `sign-in-core/src/pages/**`, `switchboard-ui/src/**`, or `switchboard-auth-ui/src/**`, or editing the effect-ban override/exception list in `.oxlintrc.json`.
  - **Check:** No new effect hooks; the Layer 1/3A exception list only shrinks and its override stays after `@shadcn/lint`.
  - **Source:** `.oxlintrc.json`, `ui-architecture-gates.unit.test.ts`, [verify-auth V7](../../verify-auth/references/signed-in-spa-shell.md#effect-ban-and-architecture-gates-v7).
  - **Insufficient:** Green lint achieved by adding a file to the exception list.
  - **Retire:** Only if the owner retires `V7`.

- **Handle:** `UI-TANSTACK-OWNERSHIP`
  - **Trigger:** Opening a WebSocket, creating a Query client, editing `person-link-query-factories.ts` / `person-link-store.ts` / Query observers / refusal handlers / invalidations, adding `fetch(` or `@tanstack/react-router` outside `sign-in-core/src/pages/**`, or changing Router `defaultPreload` / `validateSearch`.
  - **Check:** One app-scoped `PersonLinkStore` (`useSyncExternalStore`) owns the single `/ws/web` socket across signed-in routes (adopting Preboot `2a` only on `/approvals`, `/organization-admin`, `/machines`). Central reads/mutations go through `person-link-query-factories.ts` (which owns the Query defaults, closed error union, key hygiene, and refusal eviction via `evictProtectedReads` + pending-read revocation). `/approvals` (lazy `Decided` tab, `D118` `readPersonApproval` first on `/approvals/<id>`) and `/machines` share that socket and show unavailable on failed Refresh. Code-based TanStack Router stays in `sign-in-core/src/pages/**` with `defaultPreload: false` and route `validateSearch`.
  - **Source:** `person-link-query-factories.ts`, `person-link-store.ts`, `ui-architecture-gates.unit.test.ts`, [verify-auth V3–V5](../../verify-auth/references/signed-in-spa-shell.md#person-link-persistence-and-query-layer-v3-v4-v5).
  - **Insufficient:** Stubbed-socket unit test alone for single-socket reuse (`signed-in-person-link-persistence.host.e2e.test.ts` on both hosts proves `mintCount === 1`, `wsOpenCount === 1`); happy-path read tests alone for refusal eviction or failed Refresh.
  - **Retire:** When the owner changes the signed-in data-layer decision.

- **Handle:** `UI-SUSPENSE-PRELOAD`
  - **Trigger:** Editing `React.lazy`, `lazyChunk`, `<Suspense>`, `ChunkErrorBoundary`, `startTransition`/`useTransition`, or hover/intent preloading in UI packages or `sign-in-core/src/pages/**`.
  - **Check:** Every lazy boundary sits inside `<ChunkErrorBoundary>` (with retry reset) and a non-null `<Suspense>` fallback; navigation-hover preloading warms lightweight route/tab entry code only (never Markdown/TipTap composer chunks or admission RPCs; direct reply/compose hover may warm composer); use `startTransition` only for suspending transitions.
  - **Source:** `chunk-error-boundary.tsx`, `signed-in-app-factory.ts`, `AGENTS.md`.
  - **Insufficient:** Settled `01-before` frames alone for zero cold-start flash claims; record transient flash as unverified unless observed from navigation to first ready content.
  - **Retire:** When required static and browser gates enforce all boundary invariants.

- **Handle:** `UI-BUNDLE-BUDGETS`
  - **Trigger:** Adding a static import to a route island/entry, moving a lazy boundary, editing `tsdown.island.config.ts`, or changing ceilings in `island-lazy-markdown-chunks.unit.test.ts` or `page-performance.host.e2e.test.ts`.
  - **Check:** Keep decoded and transfer byte measures distinct and within the ceilings owned by `island-lazy-markdown-chunks.unit.test.ts` and `page-performance.host.e2e.test.ts`. Keep heavy/secondary UI (detail drawer, composer, TipTap, topology, `IconTooltip` popup, `ceremony` transport, modals) out of first load and preserve distinct Lucide license notices per chunk. Raising a budget ceiling needs owner approval.
  - **Source:** `island-lazy-markdown-chunks.unit.test.ts`, `page-performance.host.e2e.test.ts`, `tsdown.island.config.ts`, [verify-auth page performance](../../verify-auth/references/page-performance.md).
  - **Insufficient:** A byte number without its measure (decoded vs transfer), host, and commit.
  - **Retire:** When the owner changes the budgets.

## 5. No mock data standing in for an API error & outbound compose privacy

- **Unavailable is not empty (Blocking).** Keep failed/refused reads distinct from empty states (`store-unavailable`, `not-opened`); never render a failed API call as `"No pending approvals"`, cached data, or fixture data. Keep fixtures strictly in `sign-in-test-support/src/test-fixtures/` and `switchboard-ui-demo`. Never quietly rename public contract literals (`approval-schema.ts`).
- **Outbound compose privacy (Blocking).** Trace production approval cards, raw `offer.title`, command text, and agent `sessionId` through `packages/composer-proxy` to the serialized outbound model request: none of those sensitive fields may reach the model payload. Require a behavioral test placing unique sentinels in real production fields and confirming absence from the full emitted payload.

## 5a. Cmd+K focus, grounding, and evals

- **Handle:** `UI-CMDK-CONTRACT`
  - **Trigger:** Editing the Cmd+K trigger, lazy Agent Surface host, command intents/destinations, approval grounding (`approvalSummaryList`, `visibleItems`), `clarifyChoices`, or `packages/composer-proxy` prompt/schema/grounding.
  - **Check:** First activation (both button tap and keyboard shortcut) focuses the input immediately; typing and Enter work before the lazy host settles; Escape restores focus. Approval answers use browser-local data with explicit loading/unavailable states (never invented `"0 pending"`); `/machines` stays a destination; `clarifyChoices` stay clickable; outbound payload obeys compose privacy above.
  - **Source:** [verify-auth agent surface](../../verify-auth/references/agent-surface.md), #151, #152, #156.
  - **Insufficient:** `Control+k` alone without button-tap coverage; scripted SSE alone for prompt/schema/grounding accuracy (needs the #151 live intent eval set or a named gap).
  - **Retire:** When host suites cover both activation paths and the intent eval is a required gate.

## 5b. Approvals truthfulness and populated cold load

- **Handle:** `UI-APPROVALS-HONESTY`
  - **Trigger:** Editing approval queue rows, decided-card grace, `sessionAdmission` rows, step-up action copy, or `approval-step-up-freshness.ts`.
  - **Check:** Copy matches `resolveSessionActionStepUpMode` (`immediate`, `armed-confirm`, `armed-passkey`); `sessionAdmission` shows a short untruncated Session ID; expiry reads as time left; `ApprovalsWorkbenchPanel` Waiting lists only waiting requests (`M2ApprovalsInboxView` grace is the documented legacy exception).
  - **Source:** `approval-step-up-freshness.ts`, #156, #157.
  - **Insufficient:** Checking only one freshness state or skipping post-decision queue membership.
  - **Retire:** When browser tests assert all three freshness modes and post-decision Waiting membership.

- **Handle:** `UI-APPROVALS-COLDLOAD`
  - **Trigger:** Editing `/approvals` route imports, preloads, Preboot `2a`, `/ws/web` token mint/connect, first queue render, lazy `Decided` tab, `page-performance-observation.ts`, or `page-performance.host.e2e.test.ts`.
  - **Check:** `page-performance.host.e2e.test.ts` passes on both `cloudflare` and `node` (all seven desktop routes) plus populated Mobile WAN `/approvals` on Cloudflare, confirming non-null timing/Preboot marks (`wsMintStartOffsetMs < shellMountedMs` on `/approvals`, `/organization-admin`, `/machines` — inspect report JSON for `/machines` too).
  - **Source:** `page-performance.host.e2e.test.ts`, [verify-auth page performance](../../verify-auth/references/page-performance.md), #157.
  - **Insufficient:** Empty-queue run, Node leg for Mobile WAN, missing `Server-Timing`, or local loopback timings offered as hosted edge latency.
  - **Retire:** When the owner changes `/approvals` cold-load targets.

## 6. Strict TypeScript and Zod

Follow `.cursor/rules/ts-rules.md` and `AGENTS.md`: no `any`, unchecked `as`, non-null `!`, or new `oxlint-disable`/`@ts-expect-error`; explicit parameter/return types and discriminated `{ kind: ... }` unions; derive boundary types from Zod (`zod@4` via `check:zod`; `provider-zod` confined to Better Auth device fields per `provider-zod-boundary.unit.test.ts`), parse with `safeParse` at boundaries; descriptive filenames (no `util.ts`/`helpers.ts`).
