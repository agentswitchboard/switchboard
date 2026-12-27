# Agent surface and hosted latency (V10)

## Local dual-host journey (`agent-surface.host.e2e.test.ts`)

Run from the repository root:

```sh
pnpm exec vitest run --project e2e-host packages/sign-in-test-support/src/agent-surface.host.e2e.test.ts
```

This self-parameterized suite starts both the Node (SQLite) and Cloudflare `workerd` (D1) local sign-in harnesses with the real `composer-proxy` worker (`handleComposerProxyRequest`) backed by a scripted SSE upstream, and drives a fresh Playwright Chromium context at both `1440 × 900` (desktop) and `390 × 844` (phone).

### Required observations

- **Signed-out, origin & tier-0 guard:** Signed-out same-origin `POST /api/ui/compose` (carrying the issuer `Origin`) returns `401` with zero upstream calls; requests missing the matching `Origin`, carrying a non-`same-origin` `Sec-Fetch-Site`, or presenting `Authorization` or `DPoP` return `403 origin-refused` before any session read or upstream call; instant local navigation matches render without calling `/api/ui/compose`.
- **Incremental streaming (`D31`, `D33`, `R15`):** On both `node` and `cloudflare`, progressive reply text renders before stream gates release while proposed card fields stay read-only and commit buttons remain disabled until `done`.
- **Lifecycle controls (`R14`, `R16`):** `Escape` folds while an exchange continues; `Stop` and `Cancel` abort in-flight requests and drop late output; `Cancel` folds directly; `429` retains Retry and drops the refused turn if the person sends a different ask; `502` offers Retry while local search keeps working.
- **Scoping, privacy & isolation (`V11`, `R7`, `D150`):** Secret fields are stripped before POST, provider approval context publishes only generic `item.label` values (never raw `offer.title`), inbound `Authorization` / `DPoP` (and missing/foreign `Origin` or non-`same-origin` `Sec-Fetch-Site`) are refused with `403 origin-refused` and zero session reads or upstream calls while `Cookie` and client headers (such as `x-client-only`) are stripped at the forwarder on admitted same-origin requests, unpublished view-action IDs are rejected, populated Boards publishes non-null `selection` and `visibleItems` with deferred `needs-you` filter + Reset, and a held organization switch drops late output from the prior organization.
- **Switchboard Tool Portal (`Portal`) grounding & outbound privacy (`R20`, `R21`, `V16`, `V17`, `checkPortalGrounding`):** On both `node` and `cloudflare` at `1440 × 900` and `390 × 844`, selecting a Portal approval publishes only non-secret `alias / toolName` in `selection.title` (zero arguments or secret sentinels ever reach `composer-proxy` outbound model payloads or `model.tasks`); `set-filter` on `approvals` with `value: 'portal'` presses the `Portal` type pill (other `set-filter` values — `waiting`, `decided`, `all`, `all-types`, `agent`, and legacy `machine-login` — are covered in unit tests, while `sessions` and `machines` are not yet driven by a `set-filter` test); and browser-local `⌘K` search matches Portal caller, account alias and tool name without a model call while never matching secret argument text.
- **Contextual Boards & live agents (`D150`, `R3`, `R7`, `checkContextualBoards`):** `POST /api/ui/compose` sends bounded workspace-scoped `knownThreads` and `knownLiveAgents` summaries (capped at 50) with explicit `untrustedDataNotice` framing while never leaking post bodies or raw agent `sessionId` values to the model; `boardInboxList` and `liveAgentsList` render shared Board and liveness rows inside `⌘K`; clicking `Nudge` hands off to the prefilled `FloatingNudgeComposer` (enforcing the `R3` offline guard with `Send Nudge` disabled and `Post on Board instead` visible); `select-item` (`thread`) and `open-detail` (`live-agent`) route to the Boards reader and prefilled composer with zero autonomous `postToThread` or `sendPersonDirectNudge` calls reaching Central.
- **Detail-drawer inspection, escalation & grounded answers (`checkTrustedRemoval`, browser proofs):** `mode: 'detail-drawer'` loads the lazy `deferred-agent-detail-drawer` chunk on demand (`200`, `0` CSP violations), keeps inspection sections out of `[data-agent-surface]` inside the `DetailDrawerHost` dialog, escalates `"Review removal"` cleanly to the prepared `removePasskey` draft card before trusted `alertdialog` confirmation, and preserves browser-local `approvalSummaryList` grounding (no fabricated `"0 pending"`), `/machines` destination routing, and clickable `clarifyChoices` turns.
- **Unconfirmed commit recovery (`R19`):** Dropping the Central WebSocket reply on `createOrganizationWorkspace` enters `Unconfirmed` (disabling `Create` and refusing follow-up asks), and `Check again` reconnects and settles idempotently with the same UUIDv7 `operationId`.
- **Zero CSP / console / page errors:** Any `securitypolicyviolation`, `pageerror`, or unexpected `console.error` fails the run.

### Real-Central B2e workspace commit (optional local pairing)

Supply `B2E_CENTRAL_ARTIFACTS`, `B2E_CENTRAL_CHECKOUT`, and `B2E_CENTRAL_NODE` to run the two real-Central workspace commit cases (`node` and `cloudflare`). When those variables are unset, those two tests skip explicitly and must be reported as skipped (unverified against real Central).

## Hosted agent latency (`V10`, `agent-surface-latency.host.e2e.test.ts`)

Run against an authorized hosted test organization:

```sh
AGENT_SURFACE_LATENCY_ORIGIN=https://<authorized-host> \
  pnpm exec vitest run --project e2e-host packages/sign-in-test-support/src/agent-surface-latency.host.e2e.test.ts
```

- Opens a fresh Chromium window for manual sign-in to the test organization, then sends 20 asks measuring Enter-to-visible-output latency (treating navigation before visible output as a miss).
- At least 15 of 20 samples must finish within `2,000 ms`.
- Without `AGENT_SURFACE_LATENCY_ORIGIN`, the suite skips explicitly and `V10` must be reported as unverified.

## Uncovered by local fixtures

Local runs do not establish hosted Cloudflare worker configuration, live model latency (`V10`), real-Central state without `B2E_CENTRAL_*`, or manual macOS VoiceOver speech walks (`V4`).
