# M2b Web UI Design & Implementation Plan

- **Lead:** 🦁 Switchboard Web UI Lead
- **UI Mockup Approval:** Owner approved the M2b Web UI mockups on `2026-12-06` ("they look good").
- **Branch:** `feat/m2b-web-ui` (off `origin/main @ f4c8a9b`, keeping PR #59 untouched until merged)
- **Governing Initiative Decisions:**
  - `initiative/D116` — Two-level Org / Workspace role model, strict `workspace_members` enforcement, creator auto-enrollment, explicit audited Org Owner self-join
  - `initiative/D117` — Standing delivery roster: Claude Opus 5.5 Implementer Sidekick, OpenAI Sol Verifier & Reviewer Sidekicks
  - `initiative/D118` — MVP2 `/approvals/<id>` deeplink for direct CLI session-join approval in Switchboard Web UI
  - `initiative/D119` — Two approval families in Central: Live Agent Waiters (`approval_lifecycle_requests`) vs. One Shared Durable Central Action Envelope (`migration 0028`: `session_join`, `workspace_join`, `owner_decision`, `workspace_bot`)
  - `initiative/D120` — Retire unused `unproven_call` approval path after M2 Release 1a + DEL-15 land; direct CLI callers join via D118
  - `initiative/D121` — D118 `session_join` approval authority: Workspace Manager (`ApproveSessionJoin`) or Org Owner, signed-in, **no fresh 2FA step-up**
  - `initiative/D122` — Migration `0028` locks schema now; build D118 MVP2 right after M2 Release 1a + DEL-15 land
  - `initiative/D123` — Strict separation of `WorkspacePermission`, `WorkspaceRole` (`workspace_manager` / `workspace_operator` / reserved `workspace_member`), and `Policy`
  - `workspace-collaboration/DEL-04` (`N3`, `R4–R9`, `M3–M7`, `V3–V6`)

---

## 1. Architecture & Component Ownership

### Half A — D118 MVP2 `/approvals/<id>` Deeplink & Durable Action Card (`session_join`)

1. **HTTP Routing, Unauth Return-To, and CSP (`packages/sign-in-core`):**
   - Extend `sign-in-http-handler.ts` and `sign-in-navigation.ts` to recognize `GET /approvals/:requestId` where `:requestId` is a valid UUIDv7 (malformed segments fail closed with `404`).
   - Unauthenticated `GET /approvals/:requestId` redirects `303` to `/sign-in?approval=<id>` (matching the repository's closed `device=` continuation carrier rather than a generic `returnTo`, strictly validated as a single lowercase UUIDv7 and mutually exclusive with `device`, `authorize`, and `client_id`), carrying through `/owner-ready?approval=<id>` and landing directly on `/approvals/<id>` once signed in with an active organization.
   - `sign-in-navigation.ts` CSP (`connect-src 'self' ${centralWebSocketOrigin}`) admits `/approvals` and `/approvals/:requestId` only (never `/me`, `/people`, or other routes).
   - Pass `focusedApprovalId?: string` in the signed-in navigation island state (`signed-in-navigation.tsx` → `live-approvals-view.tsx`).

2. **Two Distinct Approval Families in Wire & Client Layer (`packages/sign-in-core/src/person-link/` + `pages/islands/`):**
   - **Family 1 — Live Agent Waiters (`approval_lifecycle_requests`):** `providerApproval` and `providerQuestion` (existing PR #59 `/ws/web` calls). Unused `unprovenCall` retired per `D120` once M2 Release 1a + DEL-15 land.
   - **Family 2 — Durable Central Action Requests (`migration 0028` shared envelope):** Typed discriminated union starting with `session_join` (extensible to `workspace_join`, `owner_decision`, `workspace_bot` without table or envelope churn).
   - **Contract Seam (pending the M2 Lead's Specta / Person-WS lock):**
     - Exact `/ws/web` RPC names, request/reply camelCase schemas, and refusal variants for reading/listing/deciding durable `session_join` requests.
     - No guessed wire shapes: Implementer commissions wait for M2 Lead's exact Specta/Rust contract before writing wire codecs.

3. **UI Anatomy & States (`packages/switchboard-auth-ui/src/approvals/`):**
   - Add **`SessionJoinApprovalCard`** (reusing our approved card anatomy: header badge `Session join`, workspace badge, human-scaled expiry, structured metadata rows for `Harness`, `Session ID`, `Machine`, `Workspace`, 1px footer divider, quiet `Decline`, primary `Approve join` — **zero 2FA step-up** per `D121`).
   - Focused deeplink view (`/approvals/<id>`):
     - Renders the single focused card prominently with a `"← All approvals"` link back to `/approvals`.
     - Explicit states: `loading` (skeleton), `waiting` (interactive one-tap `Approve join` / `Decline`), `decided` (`Approved` / `Declined` / `Decided` if decided elsewhere), `expired`, and `notVisible` (`Request not found or no longer visible` — never disclosing hidden-workspace existence).

---

### Half B — Workspace Members UI (`workspace-collaboration/DEL-04`, `D116` + `D123`)

1. **Strict Role / Permission / Policy Separation (`D123`):**
   - `WorkspaceRole` is a distinct TypeScript union from `OrganizationRole`:
     - `'workspace_manager'` — **Workspace Manager** (`Manage + Machines + Bots`, active in M2b)
     - `'workspace_operator'` — **Workspace Operator** (`Machines + Bots`, active in M2b)
     - `'workspace_member'` — **Workspace Member** (`Board & Workspace Bots only, no Machines` — **reserved** in migration 0028; decoded cleanly if present in readback, not selectable in M2b role picker until enabled)
   - UI gates mutations on explicit permissions/capabilities (`canManageMembers`, `canJoinAsOwner`), never raw org-role string checks.
   - Policy controls (machine allowances, 900s 2FA step-up prompts) remain visually and structurally separate from role assignment.

2. **Surface Integration (`packages/switchboard-auth-ui/src/admin/` + `packages/sign-in-core`):**
   - Reuse `/organization-admin` (`WorkspacesPanel`) rather than adding a parallel page:
     - Each workspace row shows membership status (`Joined · Manager`, `Joined · Operator`, or `Not joined` for Org Owners).
     - **Org Owner unjoined workspace (`R6`):** shows explicit **`Join workspace`** button calling `JoinWorkspaceAsOwner` (handles `SecondFactorRequired` with inline 900s step-up prompt; disabled with explanation when workspace is `archived`).
     - **Joined workspace:** **`Members`** action opens **`WorkspaceMembersSheet`** (reusing Switchboard's `Sheet` component):
       - Paginated `ListMembers` (`membership_id ASC`, Load more cursor, workspace-scoped).
       - **Add member** form (org-active person selector + `WorkspaceRole` selector limited to active M2b roles `workspace_manager` / `workspace_operator`; surfaces `TargetPersonInactive`, `WorkspaceArchived`, `SecondFactorRequired`).
       - **Change role** control (`UpdateMemberRole`, 900s 2FA, surfaces `LastWorkspaceManager` refusal cleanly).
       - **Remove member** control using reusable two-stage **`ConfirmedDestructiveButton`** (`Remove` → `Confirm remove`, 900s 2FA, surfaces `LastWorkspaceManager` / `TargetNotMember`).
       - **Leave workspace** control (**no 2FA** per `R7`, two-stage confirm, handles exact caller-bound `Left` lost-reply retry within 24h cleanly).
     - **Non-owner directory privacy (`R8`):** non-owners only see joined workspaces; `NotMember` on hidden/unknown workspaces never leaks existence.

3. **CSP & Person-WS Transport (`packages/sign-in-core`):**
   - Extend `sign-in-navigation.ts` CSP (`connect-src 'self' ${centralWebSocketOrigin}`) to `/organization-admin` when `WorkspaceMembershipRpc` runs over `/ws/web` (preserving zero Central `connect-src` on `/me` and `/people`).

---

### GenUI Compatibility Contract (Owner Requirement, `2026-12-06`)

- **Default GenUI Composer Model:** `anthropic/claude-haiku-5.5` (`DEFAULT_COMPOSER_MODEL` in `packages/composer-proxy/src/upstream-client.ts`, overridable via `COMPOSER_MODEL`), using strict Draft-07 JSON Schema constrained decoding (`SWITCHBOARD_COMPOSED_VIEW_JSON_SCHEMA`).
- **Schema Rules:** Every new GenUI section or proposal schema in `packages/switchboard-auth-ui/src/catalog/switchboard-view-schemas.ts` MUST use `z.strictObject(...)` and `.nullable()` (never `.optional()`) so `projectStrictProviderJsonSchema` stays valid for constrained decoding.
- **Pure, Registry-Ready Components:** `SessionJoinApprovalCard` and `WorkspaceMembersSheet` live in `packages/switchboard-auth-ui` as pure, prop-driven components (zero direct network/WebSocket/storage side effects) so both the static route and the GenUI Request Bar drawer/stage can render them identically.
- **Safe Action Boundary:**
  - **Approvals (`session_join`, `providerApproval`, `providerQuestion`):** GenUI may summarize or navigate/open them via `ApprovalSummaryListSection` / `show` / `detail-drawer`, but decisions remain strictly human-tapped.
  - **Workspace Members:** GenUI may propose `addWorkspaceMember` / `updateWorkspaceMemberRole` / `removeWorkspaceMember` via `ProposalPayloadSchema` into the Request Bar's editable proposal card, which commits ONLY through human confirmation + 900s 2FA step-up (never auto-executed by the model).
  - **Context Hygiene:** `ComposerProxyRequestSchema` forwards only non-secret workspace membership summaries (no tokens, cookies, or hidden unjoined workspace names for non-owners).

---

## 2. Implementation Slices & Delivery Roster (`D117`)

Once PR #59 merges into `main` (we will merge `origin/main` into `feat/m2b-web-ui`) and the **M2 Lead** confirms the exact migration `0028` Specta / Person-WS wire contract:

1. **Slice 1 — Wire Contracts & Routing (`packages/sign-in-core`):**
   - `/approvals/:requestId` route + unauth `returnTo` + CSP admission.
   - Closed camelCase Zod codecs matching M2 Lead's Specta exports for `session_join` durable actions and `WorkspaceMembershipRpc` (`AddMember`, `UpdateMemberRole`, `RemoveMember`, `LeaveWorkspace`, `ListMembers`, `JoinWorkspaceAsOwner`).
2. **Slice 2 — UI Components (`packages/switchboard-auth-ui`):**
   - `SessionJoinApprovalCard` + focused `/approvals/<id>` view state.
   - `WorkspaceMembersSheet` + `WorkspacesPanel` joined/unjoined Owner adoption wiring.
3. **Slice 3 — Live Island Wiring & Verification (`packages/sign-in-core` + `packages/sign-in-test-support`):**
   - Live island hooks + stand-in Central fixtures for both `session_join` deeplinks and `WorkspaceMembershipRpc` (including 900s 2FA step-up, `LastWorkspaceManager`, `WorkspaceArchived`, `NotMember`, and `Left` replay).
   - Full `CI=true pnpm check`, `pnpm test:unit`, `pnpm test:integration`, and Chromium host E2E (desktop `1440×900` + phone `390×844`).

### Sidekick Roster (per `initiative/D117` & `practices-manage-agents`)
- **🐒 Implementer Sidekick:** Claude Opus (`effort: high`, workspace-write, `complete-design`).
- **🔬 Verifier Sidekick:** OpenAI Sol (`effort: high`, write-restricted, different lineage from the Implementer).
- **🔎 Reviewer Sidekick:** OpenAI Sol (`effort: high`, fresh read-only session with no authoring history, created after Lead acceptance).

---

## 3. Open Contract Seam Questions Sent to the M2 Lead
1. Exact `/ws/web` RPC names and camelCase JSON shapes (or Specta export file path) for listing, reading, and deciding migration `0028` durable `session_join` action requests.
2. Exact `/ws/web` `WorkspaceMembershipRpc` request/reply/refusal camelCase shapes (confirming `workspace_manager` / `workspace_operator` / reserved `workspace_member` wire spelling per `D123`).
3. Confirm whether `unprovenCall` removal happens in this same M2b PR or a separate post-M2 cleanup PR (`D120`).
