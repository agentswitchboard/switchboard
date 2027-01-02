# Journeys and how to run them

The local harness serves Switchboard over HTTP on Node with SQLite or workerd with D1. It uses controlled identity providers, Turnstile, authenticators and Central. Browser cases use a fresh Playwright Chromium context (and Playwright WebKit `iPhone 15 Pro` in the `ui-taste` storyboard journey), and owner CLI cases use private temporary caches.

Run from the repository root with Node 24.7.0, the pnpm version in `package.json`, and a locally available target commit containing the journey. Install the runner with `pnpm install --frozen-lockfile`. The local journey entries check out the target in a private directory, install its locked dependencies and build it. Browser journeys install the target's pinned Chromium bundle (`ui-taste` WebKit runs also require `pnpm exec playwright install webkit`). Agents need no browser.

The permanent tests start the harness and establish readiness with a usable JWKS, the original native CLI callback or a confirmed session and its stored effects. On a live harness, `GET /api/auth/jwks` must return 200 with a usable key.

## Journeys that the feature pages use

| Journey | Run when | Entry and observations |
| --- | --- | --- |
| Passkey sign-in | The button, UV, refusal, session or audit changes | `scripts/verify-auth/passkey-sign-in.ts` · [passkey sign-in](passkey-sign-in.md) |
| Organizations | Choice, switching, People or checked membership reads change | `scripts/verify-auth/organizations.ts` · [organizations](organizations.md) |
| People | People sign-in, organization operations, request limits or audit records change | `pnpm verify:sign-in people --commit <sha>` · [People receipt](#people-receipt) |
| CLI sign-in | Bootstrap, Continue, trusted click or keyboard activation changes | `scripts/verify-auth/cli-sign-in.ts` · [CLI sign-in](cli-sign-in.md) |
| Agents | Registration, workspace binding or credential use changes | `scripts/verify-auth/agents.ts` · [agents](agents.md) |
| Deployed sign-in smoke | After a Cloudflare or hosted sign-in deploy, or when public routes, CSP, assets, error page or JWKS change | `scripts/verify-auth/deployed-smoke.ts` · [deployed smoke](deployed-smoke.md) |
| Agent surface | The signed-in shell, task exchange, declarations, compose edge or proxy changes | `pnpm exec vitest run --project e2e-host packages/sign-in-test-support/src/agent-surface.host.e2e.test.ts` exercises Node and workerd at 1440 × 900 and 390 × 844 with the real proxy and a scripted SSE provider. Report both hosts, progressive output, Stop, Retry, request contents and confirmation targets. For the real Central before/after workspace check supply `B2E_CENTRAL_ARTIFACTS`, `B2E_CENTRAL_CHECKOUT` and `B2E_CENTRAL_NODE`. Report skipped Central cases separately. · [agent surface](agent-surface.md) |
| Workspaces Boards & Inbox and composer | Board or direct-nudge person calls, the Workspaces Boards & Inbox page, its filters or paging, or the floating nudge composer change | `packages/sign-in-test-support/src/workspaces-boards-inbox.host.e2e.test.ts` with `B2E_CENTRAL_ARTIFACTS`, `B2E_CENTRAL_CHECKOUT` and `B2E_CENTRAL_NODE` on `SIGN_IN_TEST_HOST=node` and `cloudflare`, plus `pnpm test:browser` · [Boards & Inbox](workspaces-boards-inbox.md) (populated real-Central data open until staging) |
| Machine login | Device login, machine refresh rotation, clock skew, fault handling or revocation-refresh refusal changes | `scripts/verify-auth/machine-login.ts` · [machine login](machine-login.md) |
| Person CLI device login | RFC 8628 person CLI device start/poll, manual /device lookup/approve/deny, 15m step-up, never-enrolled refusal, DPoP binding, or personCliDeviceCode storage/triggers change | `pnpm exec tsx scripts/verify-auth/person-cli-device-login.ts` · [person CLI device login](person-cli-device-login.md) |

## Checks of one component

Use these for the part that the change touches, beside the feature check.

| Component | Run when | Entry and observations |
| --- | --- | --- |
| Live sync | A change affects approval notices, the shell badge, pending `/device` machine logins, or live updates to paginated Machines lists, Boards, the inbox, the workspace list, Manage, Members or Join Requests | Run `live-sync.host.e2e.test.ts` (approvals, machines) and `live-sync-boards-workspaces.host.e2e.test.ts` (Boards, inbox, workspaces), both in `packages/sign-in-test-support/src/`, with `SIGN_IN_TEST_HOST=node` and `SIGN_IN_TEST_HOST=cloudflare`. See [Live sync](#live-sync) for what each checks and the limits of the Central stand-in. |
| Self-hosted pair, one command | `switchboard-pair`, LaunchAgent, Tailscale Serve or pair health changes | `scripts/verify-auth/self-hosted-pair.ts` · [self-hosted pair](self-hosted-pair.md) |
| Self-hosted loopback staging (Tier 3) | Self-hosted Node sign-in, MCP portal, Composer proxy, local Tokio Central pairing or loopback staging wiring changes | `pnpm verify:self-hosted:staging --central-bin <path> [--composer]` (`scripts/verify-auth/self-hosted-staging-gate.ts`) · [self-hosted loopback staging](self-hosted-staging.md) |
| B2 organization and revision fence | Statement, key retention or fence behavior changes | `pnpm verify:sign-in organization` or `revision-fence` with a private `--target-file` · [organization statements](organization-statements.md), [revision fences](revision-fences.md) |
| Security checks (apparatus only) | `verification/security-checks.ts` or `verification/qualified-edits.json` changes (not required for ordinary product PRs — do not manually mutate product code) | `scripts/verify-auth/security-checks.ts` · [apparatus reference](security-checks.md) |
| Page performance | Page assets, bundles, fonts, startup requests, `Server-Timing`/OTel, Preboot `2a`, WebSocket minting or sign-in page rendering change | `pnpm verify:sign-in:perf` (`--origin <https://...>` or `--from-e2e-report <path>`, optional `--profile`, `--max-js-requests`, `--baseline`, `--markdown-summary`, `--otlp-endpoint`, fail-closed `--staging-secret-env`) and dual-host `packages/sign-in-test-support/src/page-performance.host.e2e.test.ts` (all 7 routes + Mobile WAN `/approvals`) · [page performance](page-performance.md) |
| Signed-in SPA shell & composition (V1, V2) | Signed-in SPA routing, unified CSP, Preboot `2a`, route-context admission, `<ChunkErrorBoundary>`/Suspense, private route composition, or Layer 1/3A router/fetch gates change | `SIGN_IN_TEST_HOST=node` and `cloudflare` via `packages/sign-in-test-support/src/signed-in-spa-navigation.host.e2e.test.ts`, plus `signed-in-app-composition.unit.test.ts`, `signed-in-app-factory.unit.test.ts`, `island-lazy-markdown-chunks.unit.test.ts`, and `ui-architecture-gates.unit.test.ts` · [signed-in SPA shell](signed-in-spa-shell.md) |
| Signed-in Person Link persistence & Query layer (V3, V4, V5) | Application-scoped `PersonLinkStore`, `/ws/web` single-socket reuse, P0 refusal eviction (`evictProtectedReads` + `pendingReads`), reactive Query on `/approvals` & `/machines`, step-up coordination (`call()` / `sendOnce()`), `operationId` retention, bfcache `pageshow` reload, unified Security/shell sign-out, `401`/`303` `SignedOut` handling, or TanStack Query v5 factories change | `SIGN_IN_TEST_HOST=node` and `cloudflare` via `packages/sign-in-test-support/src/signed-in-person-link-persistence.host.e2e.test.ts` (`V3`) and `live-browser-approvals.host.e2e.test.ts`, plus `packages/sign-in-core/src/pages/islands/person-link-store.unit.test.ts` (`V4`) and `packages/sign-in-core/src/pages/islands/person-link-query-factories.unit.test.ts` (`V5`) · [Person Link & Query](signed-in-spa-shell.md#person-link-persistence-and-query-layer-v3-v4-v5) |
| Signed-in effect ban & lint gates (V7) | Governed signed-in or `/device` pages in `packages/sign-in-core/src/pages`, root `.oxlintrc.json` effect/UI overrides, or Layer 1/3A effect allowlist entries change | `pnpm check` (12-gate static/lint suite) and `pnpm exec vitest run --config vitest.config.ts --project unit packages/switchboard-auth-ui/src/ui-architecture-gates.unit.test.ts` · [effect ban & architecture gates](signed-in-spa-shell.md#effect-ban-and-architecture-gates-v7) |
| Split-origin hosted app & D167 hygiene (V8, V9, V10, V12) | First-party confidential web OAuth2+PKCE, `max_age`/`acr_values` step-up, HMAC `end_session_proof`, `AuthBff` WorkerEntrypoint, `packages/app-host-cloudflare` (`__Host-` AEAD cookies, CSRF wall, `/api/ui/compose` live verification, 5m `sessionStorage` step-up), split-origin `auth.` `303` redirects, `switchboard-pair` single-origin parity, or `D167` D1 indexes/session reuse/Query `staleTime` change | `packages/sign-in-test-support/src/core-tests/first-party-web-oauth.integration.test.ts` (`V8`), `packages/sign-in-test-support/src/split-origin-app-host.host.e2e.test.ts` (`V8` workerd + `V9` HTTPS Chromium on `auth.switchboard.test` / `app.switchboard.test`), `packages/app-host-cloudflare/src/*.unit.test.ts` (`V9`), `packages/sign-in-test-support/src/core-tests/split-origin-routing.integration.test.ts`, `packages/sign-in-host-node/src/pair/*.test.ts`, and `ui-architecture-gates.unit.test.ts` (`V10`), plus `packages/sign-in-test-support/src/core-tests/d167-query-plan.integration.test.ts`, `packages/sign-in-host-cloudflare/src/worker-configuration.unit.test.ts`, and `packages/sign-in-core/src/pages/islands/person-link-query-factories.unit.test.ts` (`V12`) · [split-origin hosted app & D167 hygiene](split-origin-app-host.md) |
| Hosted agent latency (V10) | Measuring the real model on an authorized hosted test organization | Set `AGENT_SURFACE_LATENCY_ORIGIN` to the HTTPS origin and run `pnpm exec vitest run --project e2e-host packages/sign-in-test-support/src/agent-surface-latency.host.e2e.test.ts`. Sign in to the test organization in the fresh Chromium window. Report all 20 Enter-to-render samples and how many met 2,000 ms. At least 15 must qualify. Without the origin the test skips and V10 remains unverified. · [hosted latency (V10)](agent-surface.md#hosted-agent-latency-v10-agent-surface-latencyhoste2etestts) |
| UI Taste, Feel & Flow Storyboard | Signed-out or signed-in layout, responsive shell, mobile ergonomics, scroll, motion/CLS, copy or transition polish changes | `pnpm verify:sign-in:ui-taste --engine both` (`scripts/verify-auth/ui-flow-storyboard.ts`, Chromium 4× CPU + WebKit `iPhone 15 Pro`) and `SIGN_IN_TEST_HOST=cloudflare` / `node` via `packages/sign-in-test-support/src/ui-taste/ui-flow-storyboard.host.e2e.test.ts` · [UI taste, feel and flow](ui-taste-and-flow.md) |
| Bombadil UI exploration | Sign-in, Workspaces (including machine revoke), People, Security or Approvals UI changes | `pnpm verify:sign-in:bombadil --viewport all --fault-check` and `packages/sign-in-test-support/src/bombadil/bombadil-ui-exploration.host.e2e.test.ts` · [Bombadil UI exploration](bombadil-ui-exploration.md) |

## Live sync

Run both commands from the repository root with Chromium installed. Each runs both test files on one host.

```sh
SIGN_IN_TEST_HOST=node pnpm exec vitest run --config vitest.config.ts --project e2e-host packages/sign-in-test-support/src/live-sync.host.e2e.test.ts packages/sign-in-test-support/src/live-sync-boards-workspaces.host.e2e.test.ts
SIGN_IN_TEST_HOST=cloudflare pnpm exec vitest run --config vitest.config.ts --project e2e-host packages/sign-in-test-support/src/live-sync.host.e2e.test.ts packages/sign-in-test-support/src/live-sync-boards-workspaces.host.e2e.test.ts
```

**Both files use a Central stand-in** (`test-fixtures/stand-in-central-approvals.ts`). It sends the notices and applies the topic permissions itself. A pass shows what the website does with a notice. It does not show that real Central sends one after a change, limits it to the right people, or puts only topic names in it. That check is [open](#routes-that-do-not-run).

### Approvals and machines (`live-sync.host.e2e.test.ts`)

- **Approvals** appear in two windows. Answering a request or letting it expire removes it from the other window and clears the shell badge.
- **Machines** refreshes all three loaded pages after a revocation. A workspace grant appears in the other window. The unsent compose draft survives both changes, and a member subscribed only to approvals receives no machine notices.
- **Pending machine logins** add zero route-context requests on a cold `/approvals` load. The test uses the local Sign-in HTTP endpoints.
  1. `POST /api/auth/device/code` starts a login. While the code is unclaimed, simulated tab return and Refresh must leave the card and badge absent.
  2. The test verifies each code with `GET /api/auth/device?user_code=…` using the owner's session. Returning to Approvals shows the first verified login. Refresh shows the second. The badge on Machines shows one, then two, as that tab becomes visible again.
  3. The test approves both logins with `POST /api/auth/machine-login/approve`. A Central stand-in answers the enrollment requests. After both approvals settle, the test sends a synthetic `machines` notice. Both cards and the badge must disappear without reloading Approvals.

### Boards, inbox and workspaces (`live-sync-boards-workspaces.host.e2e.test.ts`)

Before most updates the test changes the stand-in's data and sends an unrelated notice. The page must stay as it was and send no read for that list. Only then does it send the matching notice. The updates must appear without a page reload.

- **Boards** (`boards` notice): a new thread and a new post in the open thread appear. An older page loaded with Load more stays. The open thread keeps its scroll position. The unsent composer draft keeps its text, its focus and the same input element.
- **Inbox** (`inbox` notice): a new mention appears under @Mentions.
- **Topics**: an owner is subscribed to all five topics. An ordinary member is subscribed only to approvals and receives no other notice.
- **Workspaces** (`workspaces` notice): Manage shows a rename and a new workspace on its second loaded page, and a new change record. The page keeps its scroll position, and the unsent New workspace name keeps its text, focus and input element. A second window that only has Boards open shows the new workspace and its thread.
- **Members and Join Requests** (`workspaces` notice): an open sheet shows a new member and a new request. The sheet keeps its scroll position, and the unsent Add member email keeps its text, focus and input element.
- **Phone**: Boards, and Manage with the Members sheet open, have no sideways overflow at 390 × 844.

The unit tests `organization-admin-live-observers.unit.test.ts` and `workspace-governance-live-observers.unit.test.ts` in `packages/sign-in-core/src/pages/islands/live-sync/` cover lost permission, passing faults, overlapping reads and reopening a sheet. This browser test does not. It also does not check the scroll position of the thread list or inside the composer.

### What live sync leaves open

Verify live Central push separately, including whether an enrollment notice can arrive before Sign-in saves the approval. Push updates for new or denied logins while the tab stays visible also need separate proof.

## Routes that do not run

Nothing here is proof. A row leaves this list when its route has run on its real target.

| Route | What is missing |
| --- | --- |
| Staging sign-in | The live journey stays open until BG staging. Run the local owner-session entry checks when staging issuer, proxy ingress or production-secret guards change. Open (live) · [staging sign-in and local owner-session entry](staging.md) |
| Live updates from real Central | No run has joined the website to a real Central that sends notices for Boards, the inbox or workspaces. The joined Central tests are pinned to a build without live notices. Run it on staging with two windows, once both sides are deployed there and before production. Open · [Live sync](#live-sync) |
| Machine revocation (B3) | Refusal of protected operations presenting an unexpired machine access token (up to 3600 s) after Central revocation. Open (owned by Central B3) |
| A person answers on the website and the waiting agent goes on | Needs a Router with real agent programs joined to the same staging or preview deployment. The two halves have checks: [approvals](feature-approvals.md) here, and the approvals feature of the Router repository's `verify-codex-router` skill. A Router in a normal build refuses a plain loopback address, so the [self-hosted loopback stack](self-hosted-staging.md) cannot carry it yet. |

## Running and reading them

`pnpm verify:sign-in --commit <sha>` runs the five baseline local journeys. Each entry accepts `--help`. Use the entry from the table to run a single journey. The self-hosted pair takes `--config`, `--central-bin` and `--evidence-dir` (see [self-hosted pair](self-hosted-pair.md) or `--help`). Run read-only post-deploy smoke with `pnpm verify:sign-in:deployed --origin <https://...>` (see [deployed smoke](deployed-smoke.md)), and run read-only cold-load page performance with `pnpm verify:sign-in:perf --origin <https://...>` (see [page performance](page-performance.md)). Each browser case has a named host where it uses the real HTTP harness. Input-only fixture cases use Chromium without a server.

Read the private report for the target commit and build, actual test identities and counts, verdict and assertion, applicable restore result, and the post-close snapshot of processes whose arguments identify the run. The snapshot covers only command lines containing the run paths. The cold-start and security driver removes its temporary checkouts and raw logs on success and retains `report.json`. Inspect the retained logs for failures. Keep credentials, response bodies and screenshots private. Software fixtures cover local behavior. The deployed settings, real provider identity, physical authenticators and hosted limits have separate proof.

## People receipt

Run `pnpm verify:sign-in people --commit <sha>`. The command prints the path to `report.json`. Check the `people-1` browser and keyboard rows, the `people-2` HTTP and storage rows, and the `people-3` record-fault rows for both `cloudflare` and `node`. The Node HTTP row allows the named workerd-only Miniflare binding case to be skipped. Each record-fault row requires at least nine passing observations. The receipt includes the target commit, build digests, actual test names and counts, verdicts and process cleanup.
