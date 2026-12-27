# Machines

**What a person can do:** let a Mac join, see it on the Machines page, and revoke it. A passing fault never ends its enrollment.

```sh
pnpm verify:sign-in --commit "$COMMIT" --flows machine-login
SIGN_IN_TEST_HOST=node pnpm exec vitest run --config vitest.config.ts --project e2e-host packages/sign-in-test-support/src/live-browser-machines.host.e2e.test.ts
SIGN_IN_TEST_HOST=cloudflare pnpm exec vitest run --config vitest.config.ts --project e2e-host packages/sign-in-test-support/src/live-browser-machines.host.e2e.test.ts
```

| Check | It passes when |
| --- | --- |
| [joining and staying joined](machine-login.md) | approval and denial work in the browser, and refresh survives repeats, races and faults |
| the Machines page | the map loads, and a confirmed change is shown |

On staging, a real Router joins that deployment and reports that it is connected.

**It does not show:** a protected call with a token that is still valid after a revocation; that route is open in [Journeys](journeys.md#routes-that-do-not-run).
