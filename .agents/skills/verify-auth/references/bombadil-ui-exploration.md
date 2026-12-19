# Bombadil UI exploration

Property-based exploration of Switchboard's web UI with [Bombadil](https://github.com/antithesishq/bombadil) `0.8.1`. Bombadil drives a headless Chrome with actions it chooses, samples the page after each one, and checks named temporal properties on every sample. Three surfaces each run against their own disposable loopback target: the signed-out sign-in page on the real local auth harness, and the approvals and organization-admin surfaces as real production components with controlled in-memory state.

## What it proves

A green run shows that no named property was violated over the reported sampled states and actions, on this build and inside the time budget, and that the witness was reached. For domain invariants, it counts because each fixture surface also has a known-wrong run in which its named property fails at the place it reads. Every surface also checks four responsive layout `always(...)` properties (`noHorizontalOverflow`, `appViewportZoomLocked`, `phoneInputsReadable`, `noFixedInsideMain`) sourced from `readLayoutHealth` in `bombadil-spec-predicates.ts`: because each `SurfaceExplorationContract` holds one `?fault=` slot, those four layout properties do not have a second built-in `known-wrong` slot and instead rest on live scratch mutation probes (`M1`–`M3`), unit tests (`bombadil-spec-predicates.unit.test.ts`), and the shared probe's permanent Chromium fault checks (`P1`–`P3` and `viewport`) in `ui-flow-storyboard.host.e2e.test.ts`. Fresh runs take different walks: three green runs are three samples, not a flake rate.

| Surface | Target | Properties and their source | Witness (must be reached within 12 s) | Known-wrong run |
| --- | --- | --- | --- | --- |
| `sign-in` | Real `startLocalAuthHarness` (workerd + D1 in the driver and host test; Node + SQLite in the host test) behind a recording loopback proxy, `/sign-in` | `noHorizontalOverflow` (`scrollWidth - min(clientWidth, innerWidth) <= 1`), `appViewportZoomLocked` (`maximum-scale=1` + `user-scalable=no` viewport lock at `< 640px`), `phoneInputsReadable` (`>= 12px` visible text inputs at `< 640px`), `noFixedInsideMain` (no visible `position: fixed` inside `main[data-sb-main]` at `< 640px`); `originStaysOnLoopback` and `signInLandmarkRendered` (B1-B sign-in page: the card with "Sign in to Switchboard" and Continue with Passkey renders within 5 s of any load); `noUncaughtExceptions`, `noConsoleErrors` (page document CSP and client-only island) | `signInInteractionWitnessed`: Continue with Passkey was pressed and its status or alert shown; keyboard focus moved onto a card button | None: green run only |
| `approvals` | `approvals-surface-app.tsx`: `SwitchboardShell`, `M2ApprovalsInboxView` (status tabs, workspace `FilterPicker`/`FilterChip`, provider approval and question cards, D119 `session_admission` and `session_full_access` cards) and `ApprovalsHomeView`; waiting and expired requests across `staging` and `production-ops` | `noHorizontalOverflow`, `appViewportZoomLocked`, `phoneInputsReadable`, `noFixedInsideMain`; `tabCountConservation`: Waiting + Decided = All (`approval-inbox-filters.tsx` tabs); `terminalCardsLocked`: a card that is not waiting exposes no enabled decision control (M2 inbox, D119); `filterChipMatchesCards`: with a workspace chip every card is in that workspace, without one the list holds the selected tab's count; `noErrors` | `tabFilterDecisionWitnessed`: a non-Waiting tab was selected, a workspace filter applied and a decision recorded: the rendered tab bar shows fewer than 5 waiting or more than 2 decided (counts span every workspace, so a filter cannot move them; a missing or unreadable tab bar never counts; the fixture's M2ApprovalsInboxView keeps a just-decided card in Waiting during its 30 s grace window, so only a decision past grace or a pre-seeded decided item moves the rendered counts) | `?fault=wrong-count` skews "Decided (n)" by one after the first decision; `tabCountConservation` must fail at or after `decisionRecorded` |
| `admin` | `admin-surfaces-app.tsx`: `SwitchboardShell` with Workspaces (`/organization-admin`), People and Security destinations, `WorkspacesPanel` with `WorkspaceMembersSheet`, join requests and the machine enrollment-revoke control, `PeoplePanel`, `SecurityPanel` | `noHorizontalOverflow`, `appViewportZoomLocked`, `phoneInputsReadable`, `noFixedInsideMain`; `navigationConsistency`: the fixture renders within 5 s, and from then on one current destination (read from `aside[data-sb-rail]` on desktop `>= 640px` and `nav[aria-label="Tab navigation"]` on phone `< 640px`, keeping "Open menu" excluded from click targets), named in the active viewport header, with its own view rendered (E5 shell); losing the current marker or view fails; `dialogBackdropConsistency`: at most one sheet and one alert dialog, never a backdrop without its popup; `countConsistency`: a shown Workspaces view declares "Active Workspaces (n)" equal to its rows (a missing number fails), and People's optional "Members (n)", when shown, equals its member rows; `noErrors` | `adminNavigationWitnessed`: People and Security visited, the "Revoke machine enrollment?" confirmation opened, and a sheet or dialog opened | `?fault=stale-count` keeps "Active Workspaces (n)" one above its rows once a sheet or dialog opened; `countConsistency` must fail at or after `dialogOrSheetOpened` |

The fault flags exist only in the fixture wrappers under `packages/sign-in-test-support/src/bombadil/`; no product code reads them.

It does not show: any signed-in page on the real harness (approvals and admin are fixtures: no live Central, no stored data, no WebSocket); a domain rule beneath the UI (each has its own generated or example test); a placed fault; a required journey such as completing passkey sign-in (see [passkey sign-in](passkey-sign-in.md)); or how a page looks.

**Machines scope.** `live-switchboard-shell.tsx` now routes `/machines`, while the Bombadil `admin` fixture (`admin-surfaces-app.tsx`) still covers Workspaces (including the machine enrollment-revoke control and its confirmation dialog), People, and Security. Full `/machines` UI flow and layout verification is covered by the [UI taste, feel and flow storyboard](ui-taste-and-flow.md) (`--journey machines`).

## Prerequisites

- Node 24.7.0, the pnpm version in `package.json`, `pnpm install --frozen-lockfile`, then `pnpm build` (the fixtures read `packages/sign-in-core/__generated__/sign-in.css` and `packages/switchboard-ui/dist/fonts`).
- A full Chrome or Chromium Bombadil can launch: it uses `$CHROME`, else `google-chrome-stable`, `google-chrome`, `chrome` or `chromium-browser` on `PATH`, else the macOS application paths. The pinned npm package ships `darwin-arm64`, `linux-x64` and `linux-arm64` binaries; other platforms are refused by name.
- No credentials, no network beyond loopback.

## Driving it

Run from the repository root:

```sh
pnpm verify:sign-in:bombadil [--surface <all|sign-in|approvals|admin>] [--host cloudflare] \
  [--viewport <desktop|phone|all>] [--time-limit <15..600 seconds>] [--evidence-dir <dir>] \
  [--fault-check] [--help]
```

Defaults: `--surface all`, `--host cloudflare` (the only host the driver runs: the Node harness keeps a Vitest clock, so `--host node` is refused and its sign-in run is a case of the host test below), `--viewport desktop` (`1280×800`; pass `phone` for the `390×844` phone lane or `all` for both desktop and phone), `--time-limit 15` per run, a new `mkdtemp` evidence directory. `--fault-check` adds the known-wrong run for `approvals` and `admin` on each selected viewport profile. On phone (`390×844`), `weightedClickTree` increases scroll weights (`ScrollDown: 3`, `ScrollUp: 2`, distance `0.55 × height`) so below-the-fold controls stay reachable within the 12 s witness bound. Each run starts its own target, then runs:

```sh
bombadil browser test --headless --time-limit <t>s --exit-on-violation --width <w> --height <h> \
  --output-path <dir>/<surface>-<desktop|phone>-<green|known-wrong>.bombadil-trace \
  --output-path-overwrite <url> <spec>
```

where `<w> × <h>` is `1280 × 800` for `desktop` and `390 × 844` for `phone`, and reads the trace from the stdout of `bombadil trace --json`; Bombadil's diagnostics stay on stderr and are not read as trace lines. Exit `0` when every run passes; `1` when a run fails or is unknown, on invalid arguments, or on an error.

The same runner backs `packages/sign-in-test-support/src/bombadil/bombadil-ui-exploration.host.e2e.test.ts` (9 cases, 15 s each: `sign-in`, `approvals`, and `admin` green at `390×844` phone on `cloudflare`, plus desktop `1280×800` `sign-in` green on `cloudflare` and `node` and `approvals`/`admin` green and known-wrong on `cloudflare`, with evidence under one subdirectory per host). The CI `e2e-host` lane runs it; Bombadil uses the runner's preinstalled Google Chrome, not Playwright's headless shell.

## Reading a run

`bombadil trace --json` prints one JSON line per sampled state. When no state followed the last action, Bombadil adds one final `TraceError` line naming its step error: `time_limit`, `stalled`, `interrupted`, `failed` (with a message) or `unknown`. Only the last line may be a `TraceError`. A `TraceError` before another line, or any line that is neither a state nor a `TraceError`, is refused as a malformed trace, never skipped. A final `time_limit` record is how a `--time-limit` run ends when the budget expires mid-action, which a slower runner makes more likely; it changes no verdict. Any other terminal step error fails the run.

The verdict rules live in `exploration-evidence.ts` and are pinned by `exploration-evidence.hegel.unit.test.ts`:

- **Green** passes only with exit `0`, the ending line `Test finished after time limit!`, at least one sampled state, no property violated, every witness step true in some sampled state, no sampled page off the loopback origin, a clean reach log, and no terminal step error other than `time_limit`. A run whose only violation is the witness is **unknown** when every one of those run checks held (at least one sampled state, no page off the loopback origin, a clean reach log, no terminal step error other than `time_limit`): the walk never did the work, so nothing is decided; rerun with a longer budget as a new run. A witness-only run that also failed one of them, such as one whose trace ended with `stalled`, is **fail**.
- **Known-wrong** passes only with exit `2`, the ending line `Test finished, finding N violation(s)!`, at least one sampled state, the named property violated, its preceding witness step seen at or before the violating state, no other property violated, no sampled page off the loopback origin, a clean reach log, and no terminal step error other than `time_limit`.

**Reach.** Each target records every request it receives. Fixture surfaces must answer every request with a status below 400; the real harness keeps its own statuses, so only the host is judged there. A request the browser sends elsewhere never reaches the record, so the sign-in proxy also swaps the page's Turnstile vendor script for a loopback stand-in (the harness's `local` Turnstile mode) and refuses with `502` any page that would still load a script, iframe, image or link off loopback; a refused page shows no sign-in card and `signInLandmarkRendered` fails. A green sign-in reach log shows one `GET /__bombadil/turnstile-stand-in.js` per `GET /sign-in`.

**A violation.** Keep the trace and command. Replay it to a new trace with the original run's viewport dimensions (`viewport.width` and `viewport.height` from `bombadil-ui-report.json`: `1280 × 800` for `desktop`, `390 × 844` for `phone`) and without `--time-limit` or `--exit-on-violation`:

```sh
bombadil browser test --headless --width <w> --height <h> --reproduce <trace> --output-path <new trace> <url> <spec>
```

Start the same target first: a fixture's `origin` changes each run, so use the `url` the report records, against a target started the same way. Return a reproduced violation as a product defect, a property asking for something its source doesn't, or a fixture not in the assumed state.

## Evidence and cleanup

`<surface>-<desktop|phone>-<green|known-wrong>.bombadil-trace`, `.log` (Bombadil's output) and `.reach-log.json` (collision-free across `--viewport all`), plus `bombadil-ui-report.json` (mode `0600`) with `viewportProfiles` and each run's `viewportProfile`, `viewport`, command, Bombadil version, exit, ending, trace summary, reach findings and verdict. Traces hold screenshots of synthetic fixture data: keep them private and never commit them. Every server and harness a run starts is closed in `finally`; evidence is kept. The host test removes its evidence directory when every run passes and prints its path otherwise.

## Known limits

- One walk per run and no seed; a failure comes back from its trace.
- Witnesses are bounded at 12 s from the start; locally they are reached in about 2-3 s.
- The approvals and admin targets render production components, but their state, callbacks and posts are the fixture's.
- The reach record covers requests that reach a loopback target, plus the sign-in page's own auto-loaded references. It does not intercept browser traffic, so a request a page script built at runtime to another origin is not recorded.
