# UI taste and craft review

Load this reference at `<policy-revision>` when a change can alter what a Switchboard page renders (`packages/sign-in-core/src/pages/**`, `packages/switchboard-ui/**`, `packages/switchboard-genui/**`, `packages/switchboard-auth-ui/**`, `packages/switchboard-ui-demo/**`, `packages/oauth-approval-ui/**`).

Capture recipes, measurement definitions, hard-fail thresholds, and verdict templates live in [verify-auth `ui-taste-and-flow.md`](../../verify-auth/references/ui-taste-and-flow.md); code rules live in [ui-portal-and-architecture.md](ui-portal-and-architecture.md) §4–§5b.

## Capture routes

Deciding frames must show the actual surface the change renders at the named head SHA:

- **Storyboard journeys.** Run `pnpm verify:sign-in:ui-taste --engine both` (Chromium 4× CPU and WebKit) when a rendered change reaches `/sign-in`, `/approvals`, `/organization-admin`, `/machines`, `/people`, or `/me`.
- **Signing-keys gap.** Storyboard journeys do not render `/me?tab=signing-keys`; changes touching that tab need their own full-resolution deciding frames from the [draft signing-keys capture route](../../verify-auth/references/ui-taste-and-flow.md#draft-capture-route-not-yet-driven), otherwise Quality stays `UNKNOWN`.
- **Other rendered surfaces.** `/device`, `switchboard-ui-demo`, `oauth-approval-ui`, or unrendered components need full-resolution deciding frames from their own local harness, browser suite, or preview (naming capture route and viewports). Green frames of other routes never substitute.

## Inspection order & accepted-design fidelity

1. Open the deciding full-resolution PNGs (at the private-storage path named in the author's proof report) **beside the accepted design artifacts** (approved mockups, settled specs, owner-annotated references) **before** reading test results, gate summaries, or author claims.
2. Only then reconcile `ui-taste-report.json` and test output against what the frames actually show.
3. Any unapproved drift in anatomy, chrome density, proportions, hierarchy, or copy fails Quality even when automated DOM checks pass. Name the gap if no accepted design reference exists.

## Craft dimensions

Judge each from the frames; metrics support looking, never replace it:

1. **First-screen hierarchy & chrome density.** Flag phone chrome ratio `> 0.40`, orphan action rows, or misaligned tab edges; locate the first real card/empty state and verify long titles wrap cleanly.
2. **Typography & loaded fonts.** Confirm `webFontLoaded.interLoaded === true`, compact `text-sm` (`14px`) search/select scale (#156), and no mid-word email splits.
3. **Shared-system consistency.** Uniform top-bar height/radius/surface, Layer 1 controls (`SearchInput`, `Select`, `ToggleChip`, `ArmedActionButton`, `DestructiveConfirmDialog`), and the six `SEMANTIC_TONES` used with one meaning each.
4. **Mobile app-mode ergonomics.** Zoom locked (`maximum-scale=1`, `user-scalable=no`) everywhere except `/machines` canvas; distinct unclipped `44×44px` tap targets via `.sb-phone-hitbox` on `32px` controls; safe-area gutters intact; no `position: fixed` inside `main`; no dead void above `PhoneBottomTabBar`.
5. **Interaction flow, focus & motion.** Smooth `01-before` -> `02-mid-transition` -> `03-settled` -> `04-return` without snaps or ghost overlays; immediate Cmd+K focus from button tap and shortcut; populated Mobile WAN `/approvals` cold load ([page-performance.md](../../verify-auth/references/page-performance.md)).
6. **Honest states & copy.** Match step-up copy to `approval-step-up-freshness.ts` (fresh vs stale), short untruncated Session IDs, time-left expiry, truthful Waiting membership, unavailable != empty, and zero placeholder slop (`lorem ipsum`, `TODO:`, `undefined`, `NaN`).
7. **Separate Working and Quality verdicts.** Reject Quality for visible craft defects even when tests pass; missing or stale frames hold Quality at `UNKNOWN`. `working PASS, quality UNKNOWN` is never "UI ready".
8. **Device-emulation boundary.** Playwright WebKit does not observe native iOS touch scroll-chaining, physical Safari toolbar/keyboard resize, or hosted edge latency — name those as unverified when a claim relies on them.

## Watch items (advisory — not part of the Quality verdict until adopted)

Report under `Advisory (watch: <ID>)`, separate from `Blocking` and `Non-blocking`:

- **`UI-COMP-01a` (Actionable error copy):** Does a failure banner tell the user what failed and what to do next, rather than bare "Temporarily unavailable"?
- **`UI-COMP-01b` (First-time owner comprehension):** On security, identity, key-custody, approval, or lifecycle pages/tabs, inspect deciding frames before tests: does IA match accepted design, can a first-time owner understand what the control governs and what clicking changes in one scan, and does any propagation wait explain itself (flagging unnecessary waits on first-ever bootstrap)? Prompted by one production UX miss; revisit on a second qualifying miss.

## Public-repo screenshot hygiene & severity

Inspect full frames for local hostnames, deployment names, account/org IDs, and real emails; keep screenshots in private storage ([verification-and-hygiene.md](verification-and-hygiene.md) §4). Quality `FAIL` or `UNKNOWN` in a scoped cell is `Blocking` for any change claiming UI readiness.
