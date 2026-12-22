# UI taste and craft review

Load this reference (from `<policy-revision>`) when a change can alter what a Switchboard page renders: `packages/sign-in-core/src/pages/**`, `packages/switchboard-ui/**`, `packages/switchboard-genui/**`, `packages/switchboard-auth-ui/**`, `packages/switchboard-ui-demo/**` or `packages/oauth-approval-ui/**`.

This file is the single home of Switchboard's screenshots-first taste and craft checklist. The capture recipe, measurement definitions, hard-fail thresholds, 6-axis critique and verdict template live in [verify-auth `ui-taste-and-flow.md`](../../verify-auth/references/ui-taste-and-flow.md); cite them from there instead of restating them. The code rules for the same surfaces are in [ui-portal-and-architecture.md](ui-portal-and-architecture.md) §4–§5b.

## Capture routes

Deciding frames must show the surface the change renders.

- **Storyboard journeys.** When a rendered change reaches one of the six storyboard journeys (`journeyRoutes` in `packages/sign-in-test-support/src/ui-taste/ui-taste-contracts.ts`: `/sign-in`, `/approvals`, `/organization-admin`, `/machines`, `/people`, `/me`), run `pnpm verify:sign-in:ui-taste --engine both`.
- The `workspaces` and `security` journeys do not render `/me?tab=signing-keys` (`workspaces` covers only Inbox and All, and `security` stays on the Personal tab). Changes that reach that tab need their own full-resolution deciding frames from the [draft signing-keys capture route](../../verify-auth/references/ui-taste-and-flow.md#draft-capture-route-not-yet-driven). Without them, Quality stays `UNKNOWN`.
- **Every other rendered surface.** `/device`, `packages/switchboard-ui-demo/**`, `packages/oauth-approval-ui/**`, and component changes that none of the six journeys renders need full-resolution deciding frames captured from that surface's own local harness, browser suite or live preview, at the same head SHA. Name the capture route and the viewports used.
- **No borrowed frames.** A green storyboard whose journeys never render the affected surface proves nothing about it. Missing deciding frames for the affected surface keep Quality `UNKNOWN`.

## Order of inspection

1. The 🔬 Verifier captures full-resolution PNGs from the named head SHA through the capture route above. For the storyboard, that is Chromium at 4× CPU slowdown and WebKit across all four viewport profiles. WebKit `phone-portrait` uses Playwright's `iPhone 15 Pro` device preset; WebKit `phone-narrow` (360 px), `phone-landscape` and `desktop` use the explicit profiles from `viewportFor` (`ui-taste-contracts.ts`), applied in `withStoryboardPage` (`packages/sign-in-test-support/src/ui-taste/ui-taste-runner.ts`).
2. A fresh 🔎 Delivery Reviewer using Claude Opus 5.5 with no prior conversation opens the deciding PNGs and the accepted visual references **before reading test results, gate summaries or the author's claims**.
3. Only then read `ui-taste-report.json`, advisory signals and test output, and reconcile them with what the frames show.

## Accepted-design fidelity first

Open the actually accepted design artifacts (approved mockups, settled design specs, and any owner-annotated reference screenshots for the PR) **side-by-side** with the rendered full-resolution PNGs. Any unapproved drift in anatomy, chrome density, proportions, hierarchy or copy fails Quality even when every automated DOM check is green. A change with no accepted reference names that gap; it does not judge itself against its own frames.

## Craft dimensions

Judge each from the frames. A green measurement supports a dimension; it never replaces looking.

1. **First-screen hierarchy and chrome density.** On the first phone frame, flag a chrome ratio above 0.40 (`mobileChromeDensity.chromeRatio`), any orphan action row, or misaligned left edges between the Workspaces tab rows. Identify the first real card or empty state in the PNG. The workspace count sits beside its badge, clear of the scroll indicator, and long titles wrap cleanly.
2. **Typography and loaded fonts.** Confirm `webFontLoaded.interLoaded === true` on every journey. Search inputs and selects keep the compact `text-sm` (14 px) scale of the Layer 1 `SearchInput` and `Select` beside neighboring controls; #156 superseded #147's 16 px phone-input rule. No mid-word email splits.
3. **Shared-system consistency and control parity.** Compare neighboring top bar controls for consistent height, corner radius and surface. On Approvals, Refresh belongs beside the command trigger and the self-linking count stays hidden. Controls come from Layer 1 (`SearchInput`, `Select`, `ToggleChip`, `ArmedActionButton`, `DestructiveConfirmDialog`), and status colors read as the six `SEMANTIC_TONES` in `packages/switchboard-ui/src/tokens/semantic-tones.ts`, one meaning each ([ui-portal-and-architecture.md](ui-portal-and-architecture.md) §4a).
4. **Mobile app-mode ergonomics.** Pinch and focus zoom stay disabled (`maximum-scale=1`, `user-scalable=no`) outside dedicated canvas views; the `/machines` topology canvas keeps its own pinch. Check that the 32 px controls keep distinct, unclipped 44 × 44 px tap areas through `.sb-phone-hitbox`. Inspect edge hits and all flagged labels. Enlarging the visible buttons to fill the hit areas costs space on the first screen. Safe-area gutters hold, nothing inside `main` is `position: fixed`, and no dead void sits above `PhoneBottomTabBar`.
5. **Interaction flow, focus and motion.** Read `01-before` → `02-mid-transition` → `03-settled` → `04-return` as one movement: no layout snaps, ghost layers or unclosed overlays. Cmd+K takes keyboard focus immediately on first activation, from both the button tap and the shortcut, accepts typing and Enter at once, and Escape returns focus cleanly ([ui-portal-and-architecture.md](ui-portal-and-architecture.md) §5a). Check cold-load timing on `/approvals` against the populated Mobile WAN case in [verify-auth `page-performance.md`](../../verify-auth/references/page-performance.md) (§5b).
6. **Honest states and copy.** After opening the screenshots, compare the action labels with `approval-step-up-freshness.ts` in both fresh and stale states. Flag a passkey prompt when step-up already satisfies the action. Match queue session IDs and remaining time to live data: `sessionAdmission` rows show a short Session ID, and expiry reads as time left, never an age-like bare duration. In `ApprovalsWorkbenchPanel`, Waiting shows only waiting requests; a decided card is never listed as Waiting (`M2ApprovalsInboxView` Waiting-tab grace via `use-decided-approval-grace.ts` is the documented legacy exception). Unavailable never renders as empty, and frames carry no placeholder slop (`lorem ipsum`, `TODO:`, `undefined`, `NaN`) ([ui-portal-and-architecture.md](ui-portal-and-architecture.md) §5 and §5b).
7. **Separate Working and Quality verdicts.** Record **Working** and **Quality** separately. Reject Quality for visible craft defects even when automated checks pass. Missing current frames, or frames captured before the last edit that can change what renders, leave Quality `UNKNOWN`. Apply the hard-reject list and verdict template in [verify-auth `ui-taste-and-flow.md`](../../verify-auth/references/ui-taste-and-flow.md); `working PASS, quality UNKNOWN` is never "UI ready".
8. **Device-emulation boundary.** Playwright WebKit (including the `iPhone 15 Pro` preset) does not observe native touch scroll-chaining, physical iOS Safari toolbar and rubber-band behavior, keyboard resize, or hosted Cloudflare edge latency ([verify-auth "Device emulation boundary"](../../verify-auth/references/ui-taste-and-flow.md#device-emulation-boundary)). A mobile claim that depends on one of these names it as unverified.

## Watch items (advisory — not part of the Quality verdict until adopted)

Report watch-item observations under `Advisory (watch: <ID>)`, separate from `Blocking` and `Non-blocking` findings. Neither watch item can cause a Quality `FAIL` until the owner adopts it.

### UI-COMP-01a. Actionable error copy (candidate extension to dimension 6)

Does the failure banner say what failed and what the user can do next? Look for a concrete action such as retrying, checking the configuration or service status, or contacting an administrator. “Temporarily unavailable” alone gives the user no next step.

### UI-COMP-01b. First-time owner comprehension (candidate dimension 9)

Apply this check when a diff touches a security, identity, key custody, approval or lifecycle page or tab under `packages/sign-in-core/src/pages/**` or `packages/switchboard-auth-ui/src/**`. A fresh 🔎 Reviewer opens the full-resolution deciding screenshots before reading test results and records what the frames show.

- Does the placement match the accepted design or the owner's information architecture (IA) decision? Note any security controls buried in unrelated sections.
- Can a first-time owner tell in one scan, in plain English, what the control governs, what to do and what changes on click?
- Does a visual stepper explain why propagation takes time, with a live countdown showing how long remains? Flag any wait on first-ever bootstrap unless an adopted security rule requires it. The screen should explain even a required wait.

DOM selector assertions, layout or chrome metrics alone, and storyboards that skip the changed page or tab cannot establish what a first-time owner sees.

One production UX miss prompted this watch item. Revisit it after a second qualifying miss. If the owner adopts it, the decision must cite the accepted design for IA and any wait on first bootstrap (genesis). Keep the visual check alongside dimensions 1 through 8 after adoption because automation alone cannot judge comprehension.

## Public-repo screenshot hygiene

Inspect the entire frame for local hostnames, deployment names, account or organization identifiers and real email addresses before a screenshot or a measurement table enters a PR body, comment or commit. Screenshots stay private evidence ([verification-and-hygiene.md](verification-and-hygiene.md) §4).

## Severity

Quality `FAIL` or `UNKNOWN` in a scoped cell is Blocking for a change that claims UI readiness (`REVIEW.md` "Severity").
