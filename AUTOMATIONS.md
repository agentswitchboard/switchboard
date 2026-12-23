# Switchboard automations

This index covers PR, main-branch, and scheduled CI. Each row names the evidence
the job produces, how failures surface, and where to start verification and
failure diagnosis. Local dual-host verification still applies where [REVIEW.md](REVIEW.md) requires it.

| Workflow and job | Trigger | Evidence and limits | Failure signal | Skills and diagnosis |
| --- | --- | --- | --- | --- |
| [CI](.github/workflows/ci.yml) · `Validation` | PR targeting `main` | `pnpm check` (12 quality gates), `pnpm python:test:host`, `pnpm test:integration`, and `pnpm test:unit`. Host E2E has separate jobs. | Failed Validation job and step output | [review-switchboard](.agents/skills/review-switchboard/SKILL.md), job logs for failure diagnosis |
| [CI](.github/workflows/ci.yml) · `Build workspace` | PR targeting `main` or push to `main` | One `pnpm build` shared by all E2E jobs in the run. Uploads package build outputs and generated UI assets for one day. | Failed build or artifact upload | [review-switchboard](.agents/skills/review-switchboard/SKILL.md), build logs |
| [CI](.github/workflows/ci.yml) · `E2E (host 1/5..5/5)` | PR targeting `main` | Full `e2e-host` project across five shards using the shared build. Sign-in fixtures default to `cloudflare` (workerd + D1). Full Node + SQLite coverage belongs to the nightly lane. | Failed shard, `e2e-host-timings-*`, and `sign-in-browser-failures-*` when produced | [verify-auth](.agents/skills/verify-auth/SKILL.md), job logs for failure diagnosis |
| [CI](.github/workflows/ci.yml) · `E2E (node parity)` | PR targeting `main` | Runs `pnpm test:browser` on every PR. This covers the `browser` project's `*.browser.unit.test.ts` UI component tests in headless Chromium against the built sign-in stylesheet. Then `SIGN_IN_TEST_HOST=node` for six suites including the Tier 1 three-binary `self-hosted-node-stack-smoke` with a Unix Central stand-in, plus `machine-refresh-resilience`, `people-record-faults`, `people-passkey-sign-in`, `management-boundaries`, and `workspace-member-candidate`. | Failed parity job or its `Browser component tests` step, `e2e-host-node-parity-timings`, and `sign-in-browser-failures-node-parity` when produced | [verify-auth](.agents/skills/verify-auth/SKILL.md), job logs for failure diagnosis |
| [CI](.github/workflows/ci.yml) · `E2E (main smoke)` | Push to `main` | Runs `people-passkey-sign-in` and `management-boundaries` with the shared build on the default host. | Failed smoke job and `sign-in-browser-failures-main-smoke` when produced | [verify-auth](.agents/skills/verify-auth/SKILL.md), smoke logs |
| [CI](.github/workflows/ci.yml) · `check` | PR targeting `main` or push to `main` | Requires `build-workspace` on both events. PRs also require `validation`, all five `e2e-host` shards and `e2e-host-node-parity`. Pushes also require `e2e-main-smoke`. Only lanes specific to the other event may skip. Any failure or cancellation fails the gate. | Failed `check` job with lane results | [review-switchboard](.agents/skills/review-switchboard/SKILL.md) |
| [Nightly Node Parity](.github/workflows/nightly-node-parity.yml) · `E2E (node 1/3..3/3)` | Daily at 07:00 UTC and manual `workflow_dispatch` | Full `e2e-host` project across three shards with `SIGN_IN_TEST_HOST=node`. This is a scheduled fixture run. | Failed nightly run, `e2e-host-node-timings-*`, and `sign-in-browser-failures-node-*` when produced | [verify-auth](.agents/skills/verify-auth/SKILL.md), job logs for failure diagnosis, [review-switchboard](.agents/skills/review-switchboard/SKILL.md) for rubric changes |
| [Nightly Page Performance](.github/workflows/nightly-page-performance.yml) | Daily at 08:00 UTC and manual `workflow_dispatch` | Chromium measurements on Cloudflare and Node fixtures, including populated mobile WAN Approvals on Cloudflare. Job summary and `nightly-page-performance-report` JSON for 30 days. | Failed measurement or report step | Check the host step and its report against [page performance assertions](packages/sign-in-test-support/src/page-performance.host.e2e.test.ts) |

Tier 1 checks real Node sign-in, portal and Composer processes against controlled Central and provider peers. The optional Tier 3 step runs once on nightly shard 1 when the repository variable `SIGN_IN_PAIR_CENTRAL_BIN` points to a compatible executable already on the runner. See [loopback staging](RELEASE.md#self-hosted-loopback-staging) for prerequisites and limits. A companion workflow in `agent-collaboration` is planned to build Central on Ubuntu.

## Shared builds and caches

Validation still builds independently as part of `pnpm check`. The E2E jobs
download `workspace-build-${{ github.run_id }}-${{ github.run_attempt }}` from
the build job using its exported artifact name. The build job packs each package's
`dist` and the `__generated__` directories for `oauth-approval-ui` and `sign-in-core`
into `workspace-build.tar.zst` to preserve executable permissions. Each consumer
checks the archive against the build job's SHA-512 checksum before extracting it
at the repository root, then checks that the Node sign-in CLI is executable.
If the artifact has expired, rerun the whole workflow to produce a fresh build.

PR jobs only restore the pnpm store and Playwright Chromium caches. On a push
to `main`, only `build-workspace` saves these caches on a miss. Both nightly workflows use the workspace build cache. Node parity runs across three shards.

## Checking CI or triaging a failure

- Find the workflow and job above and compare its coverage with the proof the change requires.
- Load the owning skill. Use [verify-auth](.agents/skills/verify-auth/SKILL.md) for local and dual-host reproduction, [review-switchboard](.agents/skills/review-switchboard/SKILL.md) for the merge bar. Diagnose failures from the failing step output and any uploaded artifacts.
- Update this index and [ci-workflow.unit.test.ts](scripts/ci-workflow.unit.test.ts) when adding, renaming, or changing a workflow lane.
