# UI, portal and architecture

Load this reference (from `<policy-revision>`) when a change touches `packages/sign-in-core/src/pages/**`, `packages/switchboard-ui/**`, `packages/switchboard-genui/**`, `packages/switchboard-auth-ui/**`, `packages/switchboard-ui-demo/**`, `packages/agent-portal-sdk/**`, `packages/config-contracts/**`, `packages/tool-*/**` (including legacy `tool-access-ui`), `packages/oauth-*/**`, `python/**`, `pnpm-lock.yaml`, a `package.json` or a `tsconfig*.json`.

## Screenshots-first UI design craft gate

The 🔬 Verifier captures full-resolution PNGs for Chromium at 4× CPU slowdown and WebKit with the iPhone 15 Pro profile. A fresh 🔎 Delivery Reviewer using Claude Opus 5.5 with no prior conversation opens the deciding PNGs **before reading test results or gate summaries**. Record **Working** and **Quality** separately. Reject Quality for visible craft defects even when automated checks pass. Missing current frames leave Quality unknown.

- **Accepted-design fidelity first:** Open the actually accepted design artifacts (approved mockups, settled design specs, and any owner-annotated reference screenshots for the PR) **side-by-side** with the rendered full-resolution PNGs. Any unapproved drift in anatomy, chrome density, proportions, hierarchy, or copy fails Quality even when every automated DOM check is green.
- On the first phone frame, flag a chrome ratio above 0.40, any orphan action row, or misaligned left edges between the Workspaces tab rows. Identify the first real card or empty state in the PNG.
- Check that the 32 px controls keep distinct, unclipped 44 × 44 px tap areas through `.sb-phone-hitbox`. Inspect edge hits and all flagged labels. Enlarging the visible buttons to fill the hit areas costs space on the first screen.
- Compare neighboring top bar controls for consistent height, corner radius and surface. On Approvals, Refresh belongs beside the command trigger and the self-linking count stays hidden.
- Confirm `webFontLoaded.interLoaded === true` on every journey. Check that the workspace count sits beside its badge, clear of the scroll indicator, and long titles wrap cleanly.
- **Nav bar & refresh placement consistency (Blocking):** Every refreshable signed-in view (any signed-in page offering a manual whole-page reload action) MUST render the shared `TopbarRefreshButton` primitive from `@agent-collaboration/switchboard-ui/shell` inside `SwitchboardShell` `topbarRightSlot` beside `⌘K` (desktop) and `phoneTopbarRightSlot` beside `⌘` (phone, `iconOnly` with `sr-only` label and `44 × 44 px` `.sb-phone-hitbox`, wrapped in `className="contents"` when portaled so `gap-phone-hitbox-gap` stays intact) — never an ad-hoc duplicate Refresh button inside page body copy or filter bars (error-state `Retry` / `Try again` actions stay inside their alerts), nor `RotateCwIcon` refresh drift or bypassing `LiveSwitchboardShell` slot publication. Keep `refreshing` visually distinct from `disabled`, pagination (`loadingMore`), and mutation locks.
- **Security & Workspaces surface ownership (Blocking):** Organization signing keys live under `Security` (`auth./me?tab=signing-keys`) as the second tab (`Personal | Organization keys`, owners only, lazy zero-WS/zero-mint on `Personal` and for non-owners); `Workspaces` remains strictly 2 tabs (`Boards & Inbox | Manage`).
- **Phone `⌘K` droplet & high-contrast working state (Blocking):** On phone, `⌘K` opens anchored top-right with a tapered droplet centered under `⌘` (`border-top-right-radius: var(--radius-sm)`) derived from CSS layout tokens and hidden when a banner intervenes; active thinking glyphs inside filled action buttons MUST use foreground contrast (`currentColor` / `var(--sb-primary-foreground)`), never matching the button's fill token.

Use the [storyboard recipe](../../verify-auth/references/ui-taste-and-flow.md) for the populated Workspaces fixture, hit tests, font checks and density measurements.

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
- **Migrations start from empty.** A new `packages/sign-in-core/drizzle/` migration only has to apply to an empty store. Any step that reads, converts or carries old stored data breaks the AGENTS.md clean-start rule. That is Blocking.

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
- **Parity.** Both hosts serve the same `pageDocument` headers (`cache-control: no-store`, `referrer-policy: no-referrer`, `x-content-type-options: nosniff`). A host that adds or rewrites a page header is a parity finding. Deployed CSP still needs separate observation; see `verify-auth`'s staging reference.

## 4. Approvals/R14 isolation and the UI layer gates

[`ui-architecture-gates.unit.test.ts`](../../../../packages/switchboard-auth-ui/src/ui-architecture-gates.unit.test.ts) enforces these, and its Layer 1, 2 and 3A checks also reject the legacy `@json-render/` literal:

- **Layer 1 (`switchboard-ui`).** No `switchboard-genui`, `switchboard-auth-ui`, `sign-in-core`, `oauth-approval-ui`, `@better-auth`, `sonner`, `input-otp` or legacy `tool-access-ui`.
- **Layer 2 (`switchboard-genui`).** No `switchboard-auth-ui`, `sign-in-core`, `@agent-collaboration/tool-host-`, `@better-auth` or legacy `tool-access-ui`.
- **Layer 3A (`switchboard-auth-ui`).** No `@agent-collaboration/tool-access-ui`, `@better-auth-ui/react`, `better-auth`, `@agent-collaboration/sign-in-core`, `fetch(`, `XMLHttpRequest`, `localStorage` or `document.cookie`, no hardcoded relative JSX `href="/..."` or `action="/..."` literals or template expressions (`findHardcodedRelativeHrefViolations`), and `@xyflow/react` / `@agent-collaboration/switchboard-ui/topology` remain transitively isolated behind the dedicated `./machines-topology` subpath (`findTopologyIsolationViolations`, covering source and built `.js`/`.d.ts` outputs across all other `tsdown.config.ts` entries). Data arrives through props only.
- **`oauth-approval-ui` Zero-SSR & legacy copy.** No `@agent-collaboration/tool-access-ui`, `hono/jsx`, `react-dom/server` or `node:fs` in code, and no legacy copy `Hermes` or `household administrator` anywhere in source (including comments).
- **`@shadcn/lint`.** `shadcn/no-raw-colors`, `no-arbitrary-values`, `no-inline-styles` and `no-restyle` are `error` across all five UI scopes in `.oxlintrc.json`.
- **R14.** `packages/sign-in-core/src` forbids `/api/approvals` relays, `ENABLE_M2_APPROVALS`, and any match for `/\b(?:ENABLE_|FEATURE_|FLAG_)?M2_APPROVALS(?:_[A-Z0-9]+)?\b|\bm2Approvals(?:Enabled|Flag|Feature)\b/u` everywhere (the `\b` word boundaries matter — for example, `MY_M2_APPROVALS_DRAFT` does not match — and `m2Approvals` matches only the exact suffixes `Enabled`, `Flag`, `Feature`). Outside the three Release 1 Live Browser `/approvals` modules, none of the M2 approvals tokens (`M2ApprovalsInboxView`, `m2DecideCallRequest`, `providerApproval`, `providerQuestion`, `unprovenCall`, `ProviderApprovalCard`, `ProviderQuestionCard`, `UnprovenCallCard`) may appear. Inside those three modules, only exact per-file tokens are allowed: `person-link/person-approval-wire.ts` (`providerApproval`, `providerQuestion`, `unprovenCall`), `pages/islands/person-approvals-calls.ts` (those three plus `m2DecideCallRequest`), and `pages/islands/live-approvals-view.tsx` (`M2ApprovalsInboxView`, `m2DecideCallRequest`).

What the gates cannot see:

- They are source-text checks. A dynamic `import(...)` containing a forbidden literal still fails the applicable text gate, whereas a token split across strings, a re-export through another package, or code placed in excluded `.test.` / `-test-harness.` files evades it (and comment stripping varies by layer).
- Read the import graph of the changed files yourself. Gate evasion is Blocking even when the gate is green.
- Changing the gate's token lists or scopes is a contract change and needs the owner's agreement.

## 5. No mock data standing in for an API error

- **Layer 3A stays dumb.** Approval and auth views render what the caller passes. Each view takes a discriminated `kind` and handles it exhaustively; `m2-approvals-inbox-view.tsx` throws on an unhandled request kind.
- **Unavailable is not empty.** The caller that owns the data must keep "unavailable" apart from "empty". `sign-in-core` stores return `store-unavailable` separately from an absent value (README), and island ports return refused or `not-opened` (`pages/islands/organization-admin-calls.ts`). Rendering a failed or refused read as the empty state ("No pending approvals"), as cached data or as fixture data is Blocking.
- **Fixtures stay in test and demo code.** Fixture data lives in `packages/sign-in-test-support/src/test-fixtures/` (for example `m2-approvals-fixture-app.tsx`) and in `packages/switchboard-ui-demo/src/prototype-state.ts`. A production package importing either, or a runtime `if (!data) return fixtures` fallback, is Blocking.
- **Contract literals are fixed.** A view or schema change must not quietly rename a public protocol literal (AGENTS.md "Boundaries"). `approval-schema.ts` holds the approvals vocabulary; a change there needs the matching producer contract.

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
