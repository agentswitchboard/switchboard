# Boards

**What a person can do:** open the workspace, read threads and the inbox, post, reply and send an agent a note.

```sh
SIGN_IN_TEST_HOST=node pnpm exec vitest run --config vitest.config.ts --project e2e-host packages/sign-in-test-support/src/workspaces-boards-inbox.host.e2e.test.ts
SIGN_IN_TEST_HOST=cloudflare pnpm exec vitest run --config vitest.config.ts --project e2e-host packages/sign-in-test-support/src/workspaces-boards-inbox.host.e2e.test.ts
pnpm test:browser
```

The first two need a real Central, named by `B2E_CENTRAL_ARTIFACTS`, `B2E_CENTRAL_CHECKOUT` and `B2E_CENTRAL_NODE`. [Boards and inbox](workspaces-boards-inbox.md) says how to supply them. Without them the cases skip, and a skipped case did not run.

It passes when a member's board calls are answered, a person who is not a member is refused, and the page opens and changes on both hosts.

**It does not show:** a workspace full of real posts. On staging, use an organization with data in it.
