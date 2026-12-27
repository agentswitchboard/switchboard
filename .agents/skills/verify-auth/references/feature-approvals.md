# Approvals

**What a person can do:** open the approvals page or a link, see everything that the agent asks for, answer once, and see that the answer counted.

```sh
SIGN_IN_TEST_HOST=node pnpm exec vitest run --config vitest.config.ts --project e2e-host packages/sign-in-test-support/src/live-browser-approvals.host.e2e.test.ts
SIGN_IN_TEST_HOST=cloudflare pnpm exec vitest run --config vitest.config.ts --project e2e-host packages/sign-in-test-support/src/live-browser-approvals.host.e2e.test.ts
```

It passes when both hosts pass in a real browser: the list appears and each request is decided with one tap, a link to one request works on desktop and phone and survives signing in, an unknown request gives nothing away, and waiting requests stay visible when the history fails.

On staging, a real request is on the page and is answered there ([RELEASE.md](../../../../RELEASE.md) section 3). That request comes from a real Router.

**It does not show:** the request text (the test's requests have no description); Central, which is a stand-in in this test; or that the waiting agent goes on after the answer. The Router repository's approvals feature shows that for an answer given by another session. For an answer given on the website see the open route in [Journeys](journeys.md#routes-that-do-not-run).
