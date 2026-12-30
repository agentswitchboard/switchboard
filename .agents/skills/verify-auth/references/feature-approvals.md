# Approvals

**What a person can do:** open the approvals page or a link, see everything that the agent asks for, answer once, and see that the answer counted.

```sh
SIGN_IN_TEST_HOST=node pnpm exec vitest run --config vitest.config.ts --project e2e-host packages/sign-in-test-support/src/live-browser-approvals.host.e2e.test.ts
SIGN_IN_TEST_HOST=cloudflare pnpm exec vitest run --config vitest.config.ts --project e2e-host packages/sign-in-test-support/src/live-browser-approvals.host.e2e.test.ts
```

It passes when both hosts pass in a real browser (`live-browser-approvals.host.e2e.test.ts`):

- **Agent approvals, tool requests and questions (`T-0228` / `T-0274`):** the list appears with full literal request text (titles, descriptions, commands, structured tool inputs, diffs, locations and attachments), long tool requests require scrolling to the end before `Allow` unlocks, each request is decided with one tap, a link to one request works on desktop and phone and survives signing in, an unknown request gives nothing away, and waiting requests stay visible when history fails.
- **Switchboard Tool Portal (`Portal`) approvals (`R21` / `V17`, `checkPortalApprovals` & `checkPortalDeeplink`):** the cross-page waiting badge counts pending Portal approvals using `filter: "waiting"` only (history `filter: "all"` loads only after switching to `All`; switching to `Decided` is covered in unit tests), >128 KiB multi-part UTF-8 arguments reassemble character-for-character by Central byte offset, a broken arguments read discards partial text and disables `Approve once` while leaving `Decline` enabled, a lost decision retries safely under one retained `operationId`, withdrawn and overdue-expired terminal cards offer no `Approve once` button while an approved historical card shows its settled status and the `Arguments expired` notice, and `/approvals/<id>` resolves via `readMcpToolApproval` on desktop and phone.

For live updates, run [Live sync](journeys.md#live-sync) (`live-sync.host.e2e.test.ts`) on both `node` and `cloudflare`. Check that two windows and the shell badge reflect approval changes, and that pending `/device` machine logins appear on tab return or Refresh and clear on a `machines` notice.

On staging, a real request is on the page and is answered there ([RELEASE.md](../../../../RELEASE.md) section 3). That request comes from a real Router.

**It does not show:** Central, which is a stand-in in this test; or that the waiting agent goes on after the answer. The Router repository's approvals feature shows that for an answer given by another session. For an answer given on the website see the open route in [Journeys](journeys.md#routes-that-do-not-run).
