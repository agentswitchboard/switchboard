# Boards

**What a person can do:** open the workspace, read threads and the inbox, post, reply and send an agent a note. New threads, posts and mentions appear without a refresh.

```sh
SIGN_IN_TEST_HOST=node pnpm exec vitest run --config vitest.config.ts --project e2e-host packages/sign-in-test-support/src/workspaces-boards-inbox.host.e2e.test.ts
SIGN_IN_TEST_HOST=cloudflare pnpm exec vitest run --config vitest.config.ts --project e2e-host packages/sign-in-test-support/src/workspaces-boards-inbox.host.e2e.test.ts
pnpm test:browser
SIGN_IN_TEST_HOST=node pnpm exec vitest run --config vitest.config.ts --project e2e-host packages/sign-in-test-support/src/live-sync-boards-workspaces.host.e2e.test.ts
SIGN_IN_TEST_HOST=cloudflare pnpm exec vitest run --config vitest.config.ts --project e2e-host packages/sign-in-test-support/src/live-sync-boards-workspaces.host.e2e.test.ts
```

The first two need a real Central, named by `B2E_CENTRAL_ARTIFACTS`, `B2E_CENTRAL_CHECKOUT` and `B2E_CENTRAL_NODE`. [Boards and inbox](workspaces-boards-inbox.md) says how to supply them. Without them the cases skip, and a skipped case did not run.

The last two check [live updates](journeys.md#live-sync) to Boards, the inbox, the workspace list, Manage, Members and Join Requests. They use a Central stand-in and need none of those variables.

It passes when a member's board calls are answered, a person who is not a member is refused, the page opens and changes on both hosts, and live updates appear without a reload or losing an unsent draft.

**It does not show:**

- A workspace full of real posts. On staging, use an organization with data in it.
- Live updates from real Central. On staging, keep two windows open, make a change in one or through an agent, and watch the other without touching it. This is [open](journeys.md#routes-that-do-not-run).
