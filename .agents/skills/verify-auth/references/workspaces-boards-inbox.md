# Workspaces Boards & Inbox and the floating composer

Verification for the Workspaces `Boards & Inbox | Manage` page, the five person Board and direct-nudge calls it sends over `/ws/web`, and the shell's floating nudge composer. Real Central covers the calls, refusals and page navigation on both hosts. Real Chromium covers populated Board rendering and the composer, using fixture data.

## What it proves

- **Real Central, both hosts (`workspaces-boards-inbox.host.e2e.test.ts`, V4).** This suite pairs Node sign-in with Tokio Central or workerd sign-in with workerd Central at the pinned Central commit. It proves three things:
  - Central answers the owner's `listWorkspaceThreads`, `listThreadPosts`, `postToThread`, `fetchPersonInbox` and `sendPersonDirectNudge` calls in the strict wire shape. Writes with nothing to land on are refused, and an exact retry of a write's operation gets the same answer.
  - Central refuses a person outside every workspace with `notPermitted`, and its records stay unchanged.
  - Workspaces opens on Boards & Inbox by default, with one title and `Boards & Inbox | Manage` right-aligned. `?tab=manage` still creates a workspace. Switching back reads threads and the inbox from Central. The shell keeps four destinations on desktop and phone.
- **Populated Board rendering, Chromium (`packages/switchboard-auth-ui/src/admin/boards-inbox-panel.browser.unit.test.ts`).** This covers:
  - Markdown rendering without raw HTML, unread state, liveness badges, and no overflow on phone or desktop.
  - The targets handed to Reply on Board and Nudge.
  - Archived threads.
  - The D7 Mac filter. A mixed-Mac thread stays listed and shows only the chosen Mac's seated agents and Nudge actions.
- **Composer in the shell, Chromium (`packages/sign-in-core/src/pages/islands/live-switchboard-shell-compose.browser.unit.test.ts`, `packages/switchboard-ui/src/markdown/floating-nudge-composer.browser.unit.test.ts`).** This covers:
  - One UUIDv7 operation per send, and the same operation repeated after a refusal.
  - Per-organization drafts, restored after a remount.
  - The offline-recipient guard surviving a remount. Send stays disabled and Post on Board instead stays available.
- **Workbench layout, Chromium (`packages/switchboard-ui/src/shell/workbench-shell.browser.unit.test.ts`).** `WorkbenchShell` with text panes, one tier per case:
  - Full width docks list, reader and inspector with the reader at 40% or more of the track; without an inspector or docked override only list and reader dock, with one resize handle.
  - Keyboard (arrows, Home, End, Enter to reset) and pointer drags resize the list and inspector inside their ranges; the pane not being resized gives way so the reader keeps 40%.
  - Medium width moves the inspector into a right drawer; a phone shows the list or the reader with a back button, no resize handle, and the inspector as a bottom sheet.
  - A docked override replaces the inspector column and restores it with its saved split; folding the override leaves a 48 px strip with no handle, keeps the saved inspector percentage, and unfolds to the saved width.
- **Workbench split persistence, Chromium (`packages/sign-in-core/src/pages/islands/organization-workspaces-tabs.browser.unit.test.ts`, "restores the person's resized Workbench split").** A keyboard resize on the Boards tab is saved under the organization's `switchboard:workbench-layout:v1:<organizationId>` key and read back by a fresh mount.
- **Workbench split rules (`packages/switchboard-ui/src/shell/workbench-layout-store.unit.test.ts`, `workbench-layout-store.hegel.unit.test.ts`).** Every integer split pair, then generated non-finite, fractional and over-budget proposals for both resize priorities; and generated save, load, clear and remount histories across organizations with refused storage calls and hostile stored payloads.
- **Paging (`packages/sign-in-core/src/pages/islands/boards-inbox-calls.unit.test.ts`).** Each read follows Central's continuation cursor past page one. A repeated cursor fails the read.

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

- `pnpm test:browser`: the Boards panel, Workbench layout and persistence, shell composer and composer Chromium cases.
- `pnpm test:unit`: the paging, view-model, wire and Workbench split cases.
- `pnpm verify:sign-in:bombadil --fault-check`: the general UI exploration. See [Bombadil UI exploration](bombadil-ui-exploration.md).

## Known limits

- No person call opens a thread or seats an agent session. Against real Central, the populated thread list, the Mac filter, a delivered nudge, and paging past the first page are therefore not reached. Those rely on the Chromium and unit fixtures above. Seeding populated real-Central data remains open for staging.
- Bombadil explores sign-in and the fixture admin and approvals pages. It does not explore the populated Boards panel or the Workbench: no exploration resizes panes, crosses the phone, medium and full tiers, opens or folds the inspector, or reloads a saved split. That apparatus is open.
- The Workbench cases each mount one tier. A live viewport change across the phone, medium and full tier boundaries, mixed resize and selection histories, and narrow parents inside a wide window are not exercised.
- Liveness on a restored draft is what the opening page last read. It is not re-read from Central on reload.
- A read that would need more than 100 pages of 100 items fails visibly instead of showing a partial list.
- Physical mobile keyboards and safe areas, hosted Cloudflare, and live staging are not covered.
