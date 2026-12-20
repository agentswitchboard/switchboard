# Switchboard automations

This index covers PR, main-branch, and scheduled CI. Each row names the evidence
the job produces, how failures surface, and where to start verification and
failure diagnosis. Local dual-host verification still applies where [REVIEW.md](REVIEW.md) requires it.

| Workflow and job | Trigger | Evidence and limits | Failure signal | Skills and diagnosis |
| --- | --- | --- | --- | --- |
| [CI](.github/workflows/ci.yml) · `Validation` | PR targeting `main` or push to `main` | `pnpm check` (12 quality gates), `pnpm python:test:host`, `pnpm test:integration`, and `pnpm test:unit`. Host E2E has separate jobs. | Failed Validation job and step output | [review-switchboard](.agents/skills/review-switchboard/SKILL.md), job logs for failure diagnosis |
| [CI](.github/workflows/ci.yml) · `E2E (host 1/3..3/3)` | PR targeting `main` or push to `main` | Full `e2e-host` project across three shards. Sign-in fixtures default to `cloudflare` (workerd + D1). Full Node + SQLite coverage belongs to the nightly lane. | Failed shard, `e2e-host-timings-*`, and `sign-in-browser-failures-*` when produced | [verify-auth](.agents/skills/verify-auth/SKILL.md), job logs for failure diagnosis |
| [CI](.github/workflows/ci.yml) · `E2E (node parity)` | PR targeting `main` or push to `main` | `pnpm test:browser` first: the `browser` project's `*.browser.unit.test.ts` UI component tests in headless Chromium against the built sign-in stylesheet. Then `SIGN_IN_TEST_HOST=node` for six suites including the Tier 1 three-binary `self-hosted-node-stack-smoke` with a Unix Central stand-in, plus `machine-refresh-resilience`, `people-record-faults`, `people-passkey-sign-in`, `management-boundaries`, and `workspace-member-candidate`. | Failed parity job or its `Browser component tests` step, `e2e-host-node-parity-timings`, and `sign-in-browser-failures-node-parity` when produced | [verify-auth](.agents/skills/verify-auth/SKILL.md), job logs for failure diagnosis |
| [CI](.github/workflows/ci.yml) · `check` | PR targeting `main` or push to `main` | Required aggregate gate. `validation`, `e2e-host`, and `e2e-host-node-parity` must all succeed. | Failed `check` job with lane results | [review-switchboard](.agents/skills/review-switchboard/SKILL.md) |
| [Nightly Node Parity](.github/workflows/nightly-node-parity.yml) · `E2E (node 1/3..3/3)` | Daily at 07:00 UTC and manual `workflow_dispatch` | Full `e2e-host` project across three shards with `SIGN_IN_TEST_HOST=node`. This is a scheduled fixture run. | Failed nightly run, `e2e-host-node-timings-*`, and `sign-in-browser-failures-node-*` when produced | [verify-auth](.agents/skills/verify-auth/SKILL.md), job logs for failure diagnosis, [review-switchboard](.agents/skills/review-switchboard/SKILL.md) for rubric changes |

Tier 1 checks real Node sign-in, portal and Composer processes against controlled Central and provider peers. The optional Tier 3 step runs once on nightly shard 1 when the repository variable `SIGN_IN_PAIR_CENTRAL_BIN` points to a compatible executable already on the runner. See [loopback staging](RELEASE.md#self-hosted-loopback-staging) for prerequisites and limits. A companion workflow in `agent-collaboration` is planned to build Central on Ubuntu.

## Checking CI or triaging a failure

- Find the workflow and job above and compare its coverage with the proof the change requires.
- Load the owning skill. Use [verify-auth](.agents/skills/verify-auth/SKILL.md) for local and dual-host reproduction, [review-switchboard](.agents/skills/review-switchboard/SKILL.md) for the merge bar. Diagnose failures from the failing step output and any uploaded artifacts.
- Update this index and [ci-workflow.unit.test.ts](scripts/ci-workflow.unit.test.ts) when adding, renaming, or changing a workflow lane.
