# Switchboard automations

This index covers PR, merge queue, main-branch, and scheduled CI. Each row names the evidence
the job produces, how failures surface, and where to start verification and
failure diagnosis. Local dual-host verification still applies where [REVIEW.md](REVIEW.md) requires it.

| Workflow and job | Trigger | Evidence and limits | Failure signal | Skills and diagnosis |
| --- | --- | --- | --- | --- |
| [CI](.github/workflows/ci.yml) · `Select CI plan` | PR targeting `main`, `merge_group`, or push to `main` | [Planner](scripts/select-ci-plan.ts) checks both sides of renames in the PR diff. Only an eligible, nonempty documentation change skips the build and tests. Pushes and merge groups always build without inspecting a diff. | Invalid event inputs or Git errors fail planning | Inspect the event SHAs and planner logs |
| [CI](.github/workflows/ci.yml) · `Validation` | Full PR or `merge_group` | Validates [flake quarantine](scripts/flake-quarantine.json), tests the cache and [source size CLIs](scripts/verify-source-sizes-cli.ts), then runs `pnpm check` including Oxlint’s `max-lines` rule. [Source folder checks](scripts/check-source-sizes.ts) reject growth beyond the limit against the base commit and run alongside integration and unit tests. | Failed Validation job and step output | [review-switchboard](.agents/skills/review-switchboard/SKILL.md), job logs |
| [CI](.github/workflows/ci.yml) · `Build workspace` | Full PR, `merge_group`, or push to `main` | One `pnpm build` shared by all E2E jobs in the run. Uploads package build outputs and generated UI assets for one day. | Failed build or artifact upload | [review-switchboard](.agents/skills/review-switchboard/SKILL.md), build logs |
| [CI](.github/workflows/ci.yml) · `E2E (host 1/4..4/4)` | Full PR or `merge_group` | Full `e2e-host` project across four shards using the shared build. Sign-in fixtures default to `cloudflare` (workerd + D1). After the host suite, shard 3 runs `pnpm test:browser` in Chromium against the built sign-in stylesheet and shard 4 runs focused Node parity. | Failed shard, `e2e-host-timings-*`, `e2e-host-node-parity-timings`, and `sign-in-browser-failures-*` when produced | [verify-auth](.agents/skills/verify-auth/SKILL.md), shard logs |
| [CI](.github/workflows/ci.yml) · `E2E (main smoke)` | Push to `main` | Runs `people-passkey-sign-in` and `management-boundaries` with the shared build on the default host. | Failed smoke job and `sign-in-browser-failures-main-smoke` when produced | [verify-auth](.agents/skills/verify-auth/SKILL.md), smoke logs |
| [CI](.github/workflows/ci.yml) · `check` | PR targeting `main`, `merge_group`, or push to `main` | Requires a successful plan with a valid boolean. Full PRs and merge groups require validation, build and all four shards. Docs-only PRs may skip those jobs. Pushes require a full plan, build and main smoke. | Any failure, cancellation or unexpected skip fails the gate | [review-switchboard](.agents/skills/review-switchboard/SKILL.md), lane results |
| [CI](.github/workflows/ci.yml) · `prune-caches` | Push to `main` with a successful build, after `check` finishes | [Pruner](scripts/prune-main-caches.ts) logs deleted cache IDs and remaining bytes across all refs. Only this job has `actions: write`. | Pruning or budget failure marks the workflow red without changing `check` | Inspect the active build keys and the [cache policy](#shared-builds-and-caches) below |
| [Nightly Node Parity](.github/workflows/nightly-node-parity.yml) · `Build workspace` | Daily at 07:00 UTC and manual `workflow_dispatch` | Builds once for all three shards and exports the SHA-512 checksum and name of the one-day artifact. | Build or upload failure blocks all shards | Inspect the package and upload steps in the build log |
| [Nightly Node Parity](.github/workflows/nightly-node-parity.yml) · `E2E (node 1/3..3/3)` | Daily at 07:00 UTC and manual `workflow_dispatch` | Full `e2e-host` project across three shards with `SIGN_IN_TEST_HOST=node`. This is a scheduled fixture run. | Failed nightly run, `e2e-host-node-timings-*`, and `sign-in-browser-failures-node-*` when produced | [verify-auth](.agents/skills/verify-auth/SKILL.md), job logs for failure diagnosis, [review-switchboard](.agents/skills/review-switchboard/SKILL.md) for rubric changes |
| [Nightly Page Performance](.github/workflows/nightly-page-performance.yml) | Daily at 08:00 UTC and manual `workflow_dispatch` | Chromium measurements on Cloudflare and Node fixtures, including populated mobile WAN Approvals on Cloudflare. Job summary and `nightly-page-performance-report` JSON for 30 days. | Failed measurement or report step | Check the host step and its report against [page performance assertions](packages/sign-in-test-support/src/page-performance.host.e2e.test.ts) |

Only the Lead may approve a quarantine. The registry records approvals and does not skip tests.
Each entry must include a tracking ticket (`issueUrl`), a `reason` for quarantine and
the suspected root `cause` (10–300 characters after trimming). If the cause is unknown,
write `cause unknown, being looked at`.
PR reviewers verify the `approvedByLead` attribution and reject attempts to re-add
expired entries. The validator checks the current file only. It does not verify signatures.

Only presentation tests whose `testName` starts with `packages/switchboard-ui/src/tokens/`
or `packages/switchboard-ui/src/topology/` are eligible. All other paths are protected
by default, including future packages, all of `switchboard-genui` and `switchboard-ui-demo`,
and the send, safety and dialog modules in `switchboard-ui`. The
[validator](scripts/validate-flake-quarantine.ts) rejects bare names, traversal
(`..`), backslashes and a second `packages/` path anywhere in the name.

Even under these two paths, core safety and invariant tests cannot be quarantined.
The validator splits camelCase and PascalCase identifiers before matching whole
segments without regard to case. It catches `stop` in `stopWorkingTurn`, `crypto`
in `webCryptoHelper` and inflected forms such as `interrupted` and `authenticated`.
Protected terms cover message delivery and loss, stop and interrupt, approvals,
store upgrades and migrations, sign-in, authentication, security and custody.

[CODEOWNERS](.github/CODEOWNERS) covers workflows, composite actions, the listed CI
scripts, the registry, CODEOWNERS itself, `AUTOMATIONS.md`, `RELEASE.md` and `REVIEW.md`.
It excludes `AGENTS.md`, `VERIFICATION.md` and `.agents/skills/**`. Automated enforcement
requires both a separate bot PR identity and enabling `require_code_owner_review`
on ruleset `28646107`.

A full PR or merge group can use five runners at once for Validation and the four shards.
The docs-only path covers eligible top-level Markdown and documentation or images
under `docs/`. Files checked by the licensing and documentation audits, active
Markdown with forbidden CLI references, and unknown paths require full CI.

Shard 4 sets `SIGN_IN_TEST_HOST=node` only for `machine-refresh-resilience`,
`people-record-faults`, `people-passkey-sign-in`, `management-boundaries`,
`workspace-member-candidate` and the Tier 1 `self-hosted-node-stack-smoke`.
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

PR and merge group jobs only restore the pnpm store and Playwright Chromium caches. On a push
to `main`, only `build-workspace` saves these caches on a miss. Both nightlies only restore
these caches. Node parity shares one verified build artifact across three shards.
Page performance builds once in its measurement job on every run.

After `check` finishes, the serialized `prune-caches` job removes superseded pnpm and
Chromium caches and retired setup-node and workspace build caches by ID on
`refs/heads/main` only. Missing active keys on main, unknown main keys or an
incomplete inventory stop deletion.
A DELETE returning HTTP 404 means the cache is already gone. Other errors stop the job.

A newer `main` push can replace a pending job in the `prune-main-caches` concurrency
group. A running job defers deletion if another push is active or a newer push exists,
even if it already finished. The next eligible run catches up using its own active keys.

The 10 GB limit (10,000,000,000 bytes) counts every ref including PRs. The job
checks remaining bytes after pruning, or the full inventory when deferred.
For a read-only preview, install the root dependencies with
`pnpm install --frozen-lockfile --ignore-scripts --filter .` and set
`GITHUB_REPOSITORY`, `ACTIVE_PNPM_CACHE_KEY` and
`ACTIVE_PLAYWRIGHT_CACHE_KEY` from the target repository and build outputs.
Run `node scripts/prune-main-caches.ts --plan` with authenticated `gh` to see
proposed deletions and projected usage. Validation tests the CLI with an isolated
fake `gh` on synthetic data.

Each browser job [launches headless Chromium](scripts/ensure-playwright-chromium.ts)
on a cache hit. A miss or failed launch triggers Playwright installation with
system dependencies. Installation and the subsequent launch must both succeed.

## Checking CI or triaging a failure

- Find the workflow and job above and compare its coverage with the proof the change requires.
- Load the owning skill. Use [verify-auth](.agents/skills/verify-auth/SKILL.md) for local and dual-host reproduction, [review-switchboard](.agents/skills/review-switchboard/SKILL.md) for the merge bar. Diagnose failures from the failing step output and any uploaded artifacts.
- Update this index and [ci-workflow.unit.test.ts](scripts/ci-workflow.unit.test.ts) when adding, renaming, or changing a workflow lane.
