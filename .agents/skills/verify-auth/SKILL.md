---
name: verify-auth
description: "Verify Switchboard's passkey, organization, CLI, agent, machine-login, self-hosted pair and deployed smoke sign-in journeys, step-up and approval-button states, and Bombadil UI exploration, on Node, workerd and hosted Cloudflare deployments. Use for changes to those flows, switchboard-pair, post-deploy verification, the B2 evidence routes or a guard's sensitivity check."
---

# Verify Switchboard sign-in

The local harness serves Switchboard over HTTP on Node with SQLite or workerd with D1. It uses controlled identity providers, Turnstile, authenticators and Central. Browser cases use a fresh Playwright Chromium context, and owner CLI cases use private temporary caches.

Run from the repository root with Node 24.7.0, the pnpm version in `package.json`, and a locally available target commit containing the journey. Install the runner with `pnpm install --frozen-lockfile`. The local journey entries check out the target in a private directory, install its locked dependencies and build it. Browser journeys install the target's pinned Chromium bundle. Agents need no browser.

The permanent tests start the harness and establish readiness with a usable JWKS, the original native CLI callback or a confirmed session and its stored effects. On a live harness, `GET /api/auth/jwks` must return 200 with a usable key.

| Journey | Run when | Entry and observations |
| --- | --- | --- |
| Passkey sign-in | The button, UV, refusal, session or audit changes | `scripts/verify-auth/passkey-sign-in.ts` · [passkey sign-in](references/passkey-sign-in.md) |
| Organizations | Choice, switching, People or checked membership reads change | `scripts/verify-auth/organizations.ts` · [organizations](references/organizations.md) |
| People | People sign-in, organization operations, request limits or audit records change | `pnpm verify:sign-in people --commit <sha>` · [People receipt](#people-receipt) |
| CLI sign-in | Bootstrap, Continue, trusted click or keyboard activation changes | `scripts/verify-auth/cli-sign-in.ts` · [CLI sign-in](references/cli-sign-in.md) |
| Agents | Registration, workspace binding or credential use changes | `scripts/verify-auth/agents.ts` · [agents](references/agents.md) |
| Self-hosted pair, one command | `switchboard-pair`, LaunchAgent, Tailscale Serve or pair health changes | `scripts/verify-auth/self-hosted-pair.ts` · [self-hosted pair](references/self-hosted-pair.md) |
| B2 organization and revision fence | Statement, key retention or fence behavior changes | `pnpm verify:sign-in organization` or `revision-fence` with a private `--target-file` · [organization statements](references/organization-statements.md), [revision fences](references/revision-fences.md) |
| Security checks | A guarded path, its test, oracle or driver changes | `scripts/verify-auth/security-checks.ts` · [scope and exact red/restore rule](references/security-checks.md) |
| Deployed sign-in smoke | After a Cloudflare or hosted sign-in deploy, or when public routes, CSP, assets, error page or JWKS change | `scripts/verify-auth/deployed-smoke.ts` · [deployed smoke](references/deployed-smoke.md) |
| Page performance | Page assets, bundles, fonts, startup requests, WebSocket minting or sign-in page rendering change | `pnpm verify:sign-in:perf --origin <https://...>` and `packages/sign-in-test-support/src/page-performance.host.e2e.test.ts` · [page performance](references/page-performance.md) |
| Workspaces Boards & Inbox and composer | Board or direct-nudge person calls, the Workspaces Boards & Inbox page, its filters or paging, or the floating nudge composer change | `packages/sign-in-test-support/src/workspaces-boards-inbox.host.e2e.test.ts` with `B2E_CENTRAL_ARTIFACTS`, `B2E_CENTRAL_CHECKOUT` and `B2E_CENTRAL_NODE` on `SIGN_IN_TEST_HOST=node` and `cloudflare`, plus `pnpm test:browser` · [Boards & Inbox](references/workspaces-boards-inbox.md) (populated real-Central data open until staging) |
| Step-up and approval buttons | The step-up form or dialog, the one-time-code input, `ConfirmActionButton`, `ArmedActionButton`, or an approval card's button colors or arming change | `pnpm test:browser` and the named unit and Hegel suites · [step-up and approval buttons](references/step-up-and-approval-buttons.md) (exploration of step-up and Option B phases open) |
| Card declarations and agent fills (DEL-AS-2) | Card declarations, agent-fill rules, the closed task-stream answer frames or the proposal lifecycle change | `pnpm exec vitest run --config vitest.config.ts --project unit packages/switchboard-auth-ui/src/catalog/card-declarations/card-declarations.hegel.unit.test.ts packages/switchboard-genui/src/proposal-state.hegel.unit.test.ts`. Unit-layer proof of the fill, schema and lifecycle rules only. Browser WebMCP tool registration and the agent-fill view (preparing a card calls no commit port; only a person's action commits the validated, edited value) have no journey: open, pending a Lead-scoped expectation |
| Bombadil UI exploration | Sign-in, Workspaces (including machine revoke), People, Security or Approvals UI changes | `pnpm verify:sign-in:bombadil --fault-check` and `packages/sign-in-test-support/src/bombadil/bombadil-ui-exploration.host.e2e.test.ts` · [Bombadil UI exploration](references/bombadil-ui-exploration.md) (step-up, Option B phases and the Workbench are not explored: open) |
| Staging sign-in | The live journey stays open until BG staging. Run the local owner-session entry checks when staging issuer, proxy ingress or production-secret guards change | Open (live) · [staging sign-in and local owner-session entry](references/staging.md) |
| Machine login | Device login, machine refresh rotation, clock skew, fault handling or revocation-refresh refusal changes | `scripts/verify-auth/machine-login.ts` · [machine login](references/machine-login.md) |
| Machine revocation (B3) | Refusal of protected operations presenting an unexpired machine access token (up to 3600 s) after Central revocation | Open (owned by Central B3) |

`pnpm verify:sign-in --commit <sha>` runs the five baseline local journeys. Each entry accepts `--help`. Use the entry from the table to run a single journey. The self-hosted pair takes `--config`, `--central-bin` and `--evidence-dir` (see [self-hosted pair](references/self-hosted-pair.md) or `--help`). Run read-only post-deploy smoke with `pnpm verify:sign-in:deployed --origin <https://...>` (see [deployed smoke](references/deployed-smoke.md)), and run read-only cold-load page performance with `pnpm verify:sign-in:perf --origin <https://...>` (see [page performance](references/page-performance.md)). Each browser case has a named host where it uses the real HTTP harness. Input-only fixture cases use Chromium without a server.

Read the private report for the target commit and build, actual test identities and counts, verdict and assertion, applicable restore result, and the post-close snapshot of processes whose arguments identify the run. The snapshot covers only command lines containing the run paths. The cold-start and security driver removes its temporary checkouts and raw logs on success and retains `report.json`. Inspect the retained logs for failures. Keep credentials, response bodies and screenshots private. Software fixtures cover local behavior. The deployed settings, real provider identity, physical authenticators and hosted limits have separate proof.

## People receipt

Run `pnpm verify:sign-in people --commit <sha>`. The command prints the path to `report.json`. Check the `people-1` browser and keyboard rows, the `people-2` HTTP and storage rows, and the `people-3` record-fault rows for both `cloudflare` and `node`. The Node HTTP row allows the named workerd-only Miniflare binding case to be skipped. Each record-fault row requires at least nine passing observations. The receipt includes the target commit, build digests, actual test names and counts, verdicts and process cleanup.
