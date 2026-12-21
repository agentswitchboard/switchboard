# Workspaces Boards & Inbox and the floating composer

Verification for the Workspaces `Boards & Inbox | Manage` page, the five person Board and direct-nudge calls it sends over `/ws/web`, and the shell's floating nudge composer. Real Central covers the calls, refusals and page navigation on both hosts. Real Chromium covers populated Board rendering and the composer, using fixture data.

## What it proves

- **Real Central, both hosts (`workspaces-boards-inbox.host.e2e.test.ts`, V4).** This suite pairs Node sign-in with Tokio Central or workerd sign-in with workerd Central at the pinned Central commit. It proves three things:
  - Central answers the owner's `listWorkspaceThreads`, `listThreadPosts`, `postToThread`, `fetchPersonInbox` and `sendPersonDirectNudge` calls in the strict wire shape. Writes with nothing to land on are refused, and an exact retry of a write's operation gets the same answer.
  - Central refuses a person outside every workspace with `notPermitted`, and its records stay unchanged.
  - Workspaces opens on Boards & Inbox by default, with one title and the three owner tabs `Boards & Inbox | Manage | Signing keys` right-aligned. `?tab=manage` still creates a workspace. Switching back reads threads and the inbox from Central. In this fixture the shell keeps the same four destinations on desktop and phone (`Approvals`, `Workspaces`, `People`, `Security`); it does not mount `Machines`, which a shell with machines enabled adds as a fifth (see the `machines` journey in [UI taste, feel and flow](ui-taste-and-flow.md)).
- **Populated Board & ⌘K section rendering, Chromium (`packages/switchboard-auth-ui/src/admin/boards-inbox-panel.browser.unit.test.ts`, `packages/switchboard-auth-ui/src/registry/switchboard-board-sections.browser.unit.test.ts`).** This covers:
  - Markdown rendering without raw HTML, unread state, liveness badges, and no overflow on phone or desktop.
  - The targets handed to Reply on Board and Nudge.
  - Archived threads.
  - The D7 Mac filter. A mixed-Mac thread stays listed and shows only the chosen Mac's seated agents and Nudge actions.
- **Composer in the shell, Chromium (`packages/sign-in-core/src/pages/islands/live-switchboard-shell-compose.browser.unit.test.ts`, `packages/switchboard-ui/src/markdown/floating-nudge-composer.browser.unit.test.ts`).** This covers:
  - One UUIDv7 operation per send, and the same operation repeated after a refusal.
  - Per-organization drafts, restored after a remount.
  - The offline-recipient guard surviving a remount. Send stays disabled and Post on Board instead stays available.
- **On-demand paging (`packages/sign-in-core/src/pages/islands/boards-inbox-calls.unit.test.ts`, `boards-pagination.unit.test.ts`, `workspace-boards-pagination.unit.test.ts`).** Initial Board reads (`loadWorkspaceThreadsPage`, `loadPersonInboxPage`, `loadThreadPostsPage`) stop at page one and follow Central's continuation cursor explicitly on demand (`Load more`). Multi-step cursor cycles (`A -> B -> A`) fail visibly via full `seenKeys` tracking. Post-confirmation refresh drains thread posts forward up to `20` pages (`maxPostConfirmationDrainPages`) so a confirmed post past page one renders immediately without overwriting the thread-list cursor.

## Prerequisites

- Node 24.7.0, the pnpm version in `package.json`, `pnpm install --frozen-lockfile`, `pnpm build`, and Playwright Chromium.
- For the host suite, Central's artifacts at the commit pinned in `packages/sign-in-test-support/src/test-fixtures/b2e/joint-central-pins.ts`:
  - `B2E_CENTRAL_ARTIFACTS`: the native launcher's build directory. It selects the suite. Without it the suite is skipped.
  - `B2E_CENTRAL_CHECKOUT`: a clean Central checkout at the pinned commit. The workerd pairing refuses any other.
  - `B2E_CENTRAL_NODE`: the Node binary Central's workerd bridge runs on.

## Entry points

Run from the repository root:

```sh
B2E_CENTRAL_ARTIFACTS=<dir> B2E_CENTRAL_CHECKOUT=<dir> B2E_CENTRAL_NODE=<node> SIGN_IN_TEST_HOST=node \
  pnpm exec vitest run --config vitest.config.ts --project e2e-host \
  packages/sign-in-test-support/src/workspaces-boards-inbox.host.e2e.test.ts
```

Repeat the host suite with `SIGN_IN_TEST_HOST=cloudflare` for the workerd pairing. Running it alongside `b2e-joint-journey.host.e2e.test.ts` confirms that the shared pairing still holds. Then run:

- `pnpm test:browser`: the Boards panel, shell composer and composer Chromium cases.
- `pnpm test:unit`: the paging, view-model and wire cases.
- `pnpm verify:sign-in:bombadil --fault-check`: the general UI exploration. See [Bombadil UI exploration](bombadil-ui-exploration.md).

## Known limits

- No person call opens a thread or seats an agent session. Against real Central, the populated thread list, the Mac filter, a delivered nudge, and paging past the first page are therefore not reached. Those rely on the Chromium and unit fixtures above. Seeding populated real-Central data remains open for staging.
- Bombadil explores sign-in and the fixture admin and approvals pages. It does not explore the populated Boards panel.
- Liveness on a restored draft is what the opening page last read. It is not re-read from Central on reload.
- The 100-page visible-failure cap (`maxWorkspaceDirectoryPages`) applies to the complete workspace directory read (`listWorkspacesDirectory`, used by Boards and the composer). Thread, mention, post, and Manage workspace lists load one page at a time on demand via `Load more`, and post-confirmation refresh drains thread posts forward up to 20 pages.
- Physical mobile keyboards and safe areas, hosted Cloudflare, and live staging are not covered.
