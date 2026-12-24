# Verifying a Switchboard change

## Where the rules are read from

Before declaring verification complete, the 🔬 Verifier reads this index and
`.agents/skills/verify-auth/**` at the destination commit before the change
(`<policy-revision>`), as defined in
[REVIEW.md](REVIEW.md#where-the-rules-are-read-from). Use
`git show <policy-revision>:<path>` and record the resolved SHA. Evaluate
proposed rule changes separately. Run the checks on the candidate.

## Changed paths and mandatory verification

Apply every matching row. Use the
[verify-auth journey table](.agents/skills/verify-auth/SKILL.md) for the entry
point, fixtures, dual-host requirements (`SIGN_IN_TEST_HOST=node` and
`cloudflare`), and limits of each observation.

| Changed paths | Required evidence |
| --- | --- |
| `packages/sign-in-core/**`, `packages/sign-in-host-node/**`, `packages/sign-in-host-cloudflare/**` | Affected dual-host journeys in [verify-auth](.agents/skills/verify-auth/SKILL.md) ([passkey sign-in](.agents/skills/verify-auth/references/passkey-sign-in.md), [organizations](.agents/skills/verify-auth/references/organizations.md), [CLI sign-in](.agents/skills/verify-auth/references/cli-sign-in.md), [agents](.agents/skills/verify-auth/references/agents.md), [machine login](.agents/skills/verify-auth/references/machine-login.md), [organization statements](.agents/skills/verify-auth/references/organization-statements.md), [revision fences](.agents/skills/verify-auth/references/revision-fences.md)) and [security checks](.agents/skills/verify-auth/references/security-checks.md) red/restore proof for guarded paths. |
| `packages/switchboard-auth-ui/**`, `packages/switchboard-ui/**`, `packages/app-host-cloudflare/**`, `packages/sign-in-core/src/pages/**`, `packages/oauth-approval-ui/**`, `packages/tool-access-ui/**` | Affected [signed-in SPA shell](.agents/skills/verify-auth/references/signed-in-spa-shell.md), [split-origin hosted app & D167 hygiene](.agents/skills/verify-auth/references/split-origin-app-host.md), [UI taste, feel and flow](.agents/skills/verify-auth/references/ui-taste-and-flow.md), [Bombadil UI exploration](.agents/skills/verify-auth/references/bombadil-ui-exploration.md), and [page performance](.agents/skills/verify-auth/references/page-performance.md) journeys. |
| `packages/composer-proxy/**`, `packages/sign-in-core/src/person-link/**` | [Agent surface](.agents/skills/verify-auth/references/agent-surface.md) and [Boards & Inbox](.agents/skills/verify-auth/references/workspaces-boards-inbox.md) journeys across Node and workerd. |
| `packages/sign-in-host-node/src/pair/**`, `packages/tool-host-node/**` | [Self-hosted pair](.agents/skills/verify-auth/references/self-hosted-pair.md) and [self-hosted loopback staging](.agents/skills/verify-auth/references/self-hosted-staging.md). |
| Hosted Worker entrypoints, public routes, CSP, assets, JWKS, or Wrangler templates | [Deployed smoke](.agents/skills/verify-auth/references/deployed-smoke.md), [staging sign-in](.agents/skills/verify-auth/references/staging.md), and the non-empty real-Chromium staging gate in [RELEASE.md](RELEASE.md). Staging and production deploys require separate authorization. |

## What the verification receipt must contain

Name the tested commit SHA, target, and rule source (`<policy-revision>`).
Include exact commands, exit codes, observed outputs, pass/fail/skip counts,
applicable red/restore results, and any unverified gap. Preserve open journeys.
A missing route leaves the corresponding behavior unverified.

## CI boundary

The [nightly Node parity workflow](.github/workflows/nightly-node-parity.yml)
and [nightly page performance workflow](.github/workflows/nightly-page-performance.yml)
run off pull-request CI (see [AUTOMATIONS.md](AUTOMATIONS.md)). Changes
affecting dual-host parity, query plans, or page budgets still carry their own
verification receipt before merge.
