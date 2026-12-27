# Assistant

**What a person can do:** ask the assistant on the website, watch the answer appear, stop it, and confirm what it proposes before anything happens.

```sh
pnpm exec vitest run --config vitest.config.ts --project e2e-host packages/sign-in-test-support/src/agent-surface.host.e2e.test.ts
```

It passes when both hosts pass at desktop and phone size: the answer appears bit by bit, Stop and Retry work, and an action runs only after a click. [Agent surface](agent-surface.md) names every observation and the optional real Central.

**It does not show:** a real model; the test uses a scripted one. The [hosted latency](agent-surface.md#hosted-agent-latency-v10-agent-surface-latencyhoste2etestts) run measures the real one on a test organization.
