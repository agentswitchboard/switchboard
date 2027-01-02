# UI taste, feel and flow storyboard

Four-beat interaction storyboard and layout, scroll, shift and frame-pacing verification for Switchboard's web UI (`scripts/verify-auth/ui-flow-storyboard.ts`, backed by `packages/sign-in-test-support/src/ui-taste/`). Each run drives six real Switchboard routes against a disposable local auth harness (`workerd` + D1 in the CLI; `workerd` + D1 and Node + SQLite in the host E2E suite) and stand-in Central approvals/directory backend, capturing four beats per journey (`01-before`, `02-mid-transition`, `03-settled`, `04-return`) in dark mode with service workers blocked and a loopback Turnstile stub.

Passing automated measurements prove structural, scroll and motion invariants only. Visual taste, craft and readability still require opening `storyboard-index.html` and the full-resolution PNG frames and recording separate **Working** and **Quality** verdicts below.

## Prerequisites

- Node 24.7.0, the pnpm version pinned in `package.json`, `pnpm install --frozen-lockfile`, then `pnpm build`.
- Pinned Playwright Chromium (`playwright@1.61.1`), plus WebKit installed with:
  ```sh
  pnpm exec playwright install webkit
  ```
- **Fail-closed WebKit prerequisite:** When the WebKit binary is missing, `classifyLaunchError` wraps Playwright's missing-executable error (`Executable doesn't exist at `) in `UiTastePrerequisiteError`, prints `WebKit is missing. Run pnpm exec playwright install webkit.` to stderr, and exits `1`. Unrelated browser launch errors surface verbatim.
- No external credentials and no network beyond loopback.

## Driving it

Run from the repository root:

```sh
pnpm verify:sign-in:ui-taste [--engine <chromium|webkit|both>] \
  [--viewport <all|phone-portrait|phone-narrow|phone-landscape|desktop>] \
  [--journey <all|sign-in-landing|approvals|workspaces|machines|people|security>] \
  [--host cloudflare] [--timeout-ms <ms>] [--evidence-dir <dir>] [--help]
```

Defaults:

- `--engine chromium` (runs Chromium with `4×` CPU throttling via CDP `Emulation.setCPUThrottlingRate`; pass `--engine both` for full Chromium `4×` CPU + Playwright WebKit `iPhone 15 Pro` verification).
- `--viewport all` (all four viewport profiles below).
- `--journey all` (all six journeys below).
- `--host cloudflare` (local `workerd` + D1; `--host node` is refused because the Node harness uses a Vitest clock — run the Node leg via `SIGN_IN_TEST_HOST=node pnpm test:e2e:host packages/sign-in-test-support/src/ui-taste/ui-flow-storyboard.host.e2e.test.ts`).
- `--timeout-ms 30000` (positive integer per journey and browser launch, up to `2147483647`).
- `--evidence-dir <dir>` (must be a new or empty private `0700` directory; defaults to a fresh `mkdtemp` directory `switchboard-ui-taste-*` under the OS temp dir).

Exit codes: `0` when every journey passes; `1` on a journey failure, invalid arguments, or a missing prerequisite.

The same runner backs `packages/sign-in-test-support/src/ui-taste/ui-flow-storyboard.host.e2e.test.ts` (selectable `SIGN_IN_TEST_HOST=cloudflare` or `node`, Chromium `phone-portrait` and `desktop` across all six journeys, plus permanent CSP-safe CSSOM/DOM sensitivity probes `P1`–`P11`). Unit tests for verdict evaluation, WebKit `null` fields, HTML escaping and viewport definitions live in `packages/sign-in-test-support/src/ui-taste/ui-taste-contracts.unit.test.ts`, and two-pass frame-pacing isolation sequencing unit tests live in `packages/sign-in-test-support/src/ui-taste/ui-taste-runner.unit.test.ts`.

**P10** aborts the Inter WOFF2 request before navigation and requires a `webFontLoaded` failure even if the browser also reports a network error. **P11** checks a bare 28 px button, a 32 px button with a working hitbox and the same button clipped by its parent. Only the first and last should be flagged. It also adds a lone Refresh row, a marked Load more footer and a “No matches” message with a Clear button. Removing Refresh must bring the orphan count back to zero.

## Journeys, viewports and engines

### Six real journeys

Before sampling `pageLoadCls` and capturing `01-before`, every journey waits for its route readiness landmark, up to 3000 ms for `document.fonts.status === 'loaded'` with no Inter face still loading, and 4 `requestAnimationFrame`s so initial load and async WebSocket hydration settle cleanly inside `pageLoadCls`. After `01-before`, the runner exercises the active scroll owner (`scrollActiveOwner`), resets scroll to zero (`restoreScroll`), runs 40-frame RAF pacing (`measureFramePacing`) concurrently with a screenshot-free cold transition pass (`interactionCls` drained immediately after), and then runs a second transition pass to capture the `02-mid-transition`, `03-settled`, and `04-return` screenshots (`cspViolations` drained cumulatively afterward) so Playwright PNG readback and compression cannot distort `framePacing`. Consequently, `framePacing` and `interactionCls` describe the first (cold) transition pass, while the captured `02-mid-transition`, `03-settled`, and `04-return` screenshots depict the second (warm) pass.

| Journey | Route & seed | Beat 1 readiness (`01-before`) | Transition (`02-mid-transition` → `03-settled` → `04-return`) |
| --- | --- | --- | --- |
| `sign-in-landing` | `/sign-in` (signed out) | `[data-sign-in-island-mounted] [data-sb-view="sign-in-card"]` | Focus `Continue with Passkey` → button focused → blur and scroll reset |
| `approvals` | `/approvals` (signed in, **8** waiting approvals: 7 provider approvals + 1 synthetic personal Switchboard Tool Portal approval in `Design` ordered 2nd by deadline so phone scrolls in Chromium and WebKit) | 8th `[data-approval-row]` rendered and the Portal row resolves workspace `Design` (showing the `Portal` type pill — second after `All` — the caller-to-account/tool queue row, `Only you` badge and `Design` workspace chip) | Click 2nd queue row (Portal approval) → selected `PortalApprovalCard` (three-step rail on desktop, vertical spine on phone) visible with `[data-sb-portal-arguments-summary]` loaded → click `Back to Queue` (or 1st row on desktop split pane) and scroll reset |
| `workspaces` | `/organization-admin` (signed in, 15 active synthetic threads in `Design`, including a long title) | Wait for `Inbox 15` and the 15th thread in `Design`. In `01-before`, `Inbox 15` matches `[Design] 15` and `Mentions 0` reflects the empty personal inbox. | Click `All` segment → `All` `aria-selected="true"` → click `Inbox` and scroll reset |
| `machines` | `/machines` (signed in, two active synthetic machines). Both have access to `Release Operations`. For `Design`, `workstation-pro.local` shows `No access` and `build-runner.local` shows `Granted`. | Inside `main [aria-busy="false"]`, the second `[data-machine-row]` is visible and the first shows `Release Operations`. Check that the full name fits on one line beside `Withdraw access`. | Tap the floating `⌘K` button on phone, or press `Control+k` elsewhere → `combobox "Ask Switchboard"` visible → press `Escape` until `[data-agent-openness="folded"]` and scroll reset |
| `people` | `/people` (signed in, **5** directory rows: members `owner@example.invalid` and `bob@example.invalid`; pending invitations `browser-member-001@example.invalid`, `sam@example.invalid`, `lee@example.invalid`, so `/people` scrolls on both engines) | `Look up browser-member-001@example.invalid` and `Look up bob@example.invalid` rendered | `02-mid-transition` captured immediately after the scroll beat → click `Look up bob@example.invalid`, wait for `Member · Member`, scroll `#membership-email` into view → clear/blur input and scroll reset |
| `security` | `/me` (signed in, empty passkeys) | `[data-sb-view="security"]` non-busy showing `No passkeys yet.` | Tap the floating `⌘K` button on phone, or press `Control+k` elsewhere → `combobox "Ask Switchboard"` visible → press `Escape` until folded and scroll reset |

**Seeded email scope:** The 5 synthetic addresses on `/people` intentionally use short `@`/`.`-delimited segments that fit inside the 3-column phone table. `midWordEmailBreaks` verifies `word-break !== 'break-all'` and single-rect text nodes across every visible email cell (`checkedEmails >= 5` on `/people`), while arbitrarily long unbroken email tokens remain outside this seeded fixture.

### Draft capture route (not yet driven)

The `workspaces` storyboard captures only Inbox and All. It never opens `/me?tab=signing-keys`. Report the missing signing-keys frames as a coverage gap and keep this route `draft` until you implement and run it.

Capture full-resolution PNGs of the tab in Chromium and WebKit on desktop and phone. Cover the empty (genesis) state, the timed-wait stepper, the active state and an actionable error. Use the [UI taste and craft checklist](../../review-switchboard/references/ui-taste-review.md) to review the frames.

### Four viewport profiles × two engines

| Profile | Chromium (`cpuThrottleRate: 4`) | WebKit (`cpuThrottleRate: null`) | Phone-only checks (`innerWidth < 640`) | Active scroll owner |
| --- | --- | --- | --- | --- |
| `phone-portrait` | `390×844`, `3×`, `isMobile`, `hasTouch` | `devices['iPhone 15 Pro']` (`393×659`, `3×`, `isMobile`, `hasTouch`, mobile UA) | Active | `document.scrollingElement` |
| `phone-narrow` | `360×800`, `3×`, `isMobile`, `hasTouch` | `360×800`, `3×`, `isMobile`, `hasTouch` | Active | `document.scrollingElement` |
| `phone-landscape` | `844×390`, `3×`, `isMobile`, `hasTouch` | `844×390`, `3×`, `isMobile`, `hasTouch` | Inactive (`844 >= 640` renders desktop `sm:` chrome) | Deepest scrollable descendant of `main[data-sb-main]`, else `main[data-sb-main]`, else `document.scrollingElement` |
| `desktop` | `1440×900`, `1×`, `isMobile: false`, `hasTouch: false` | `1440×900`, `1×`, `isMobile: false`, `hasTouch: false` | Inactive | Deepest scrollable descendant of `main[data-sb-main]`, else `main[data-sb-main]`, else `document.scrollingElement` |

## Hard-fail vs advisory thresholds

### Hard-fail invariants (`evaluateUiTasteJourney`)

Every failure key below turns the journey and overall report verdict to `FAIL`:

1. **`horizontalOverflowPx <= 1`:** Measured as `Math.max(0, Math.round(documentElement.scrollWidth - layoutWidth))` where `layoutWidth = documentElement.clientWidth > 0 ? Math.min(documentElement.clientWidth, window.innerWidth) : window.innerWidth`. Comparing against `min(clientWidth, innerWidth)` prevents Chromium `isMobile: true` layout-viewport expansion from hiding overflow.
2. **`appViewportZoomLocked === true` and `undersizedPhoneInputs.length === 0`:** Active when `window.innerWidth < 640`. Verifies the app-mode viewport meta carries `maximum-scale=1` and `user-scalable=no` (blocking browser focus/pinch zoom while `@xyflow/react` keeps canvas pinch on `/machines`), and flags visible text-like `input, textarea, select, [contenteditable="true"]` (excluding `hidden`, `checkbox`, `radio`, `button`, `submit`, `reset`, `file`, `range`, `color`) with computed `fontSize < 12px`.
3. **`fixedInsideMainCount === 0`:** Active when `window.innerWidth < 640`. Counts visible descendants inside `main[data-sb-main]` whose computed `position === 'fixed'`.
4. **`midWordEmailBreaks.length === 0`:** Checks innermost visible email elements in `table[aria-label="Members"|"Pending invitations"|"Invitations"]`. Flags `wordBreak === 'break-all'` or `Range.getClientRects().length > 1` on any non-empty text node.
5. **`stickyHeaderOcclusionPx === null || stickyHeaderOcclusionPx <= 2`:** Active only when `window.innerWidth < 640`, `window.scrollY > 0` after the scroll beat, and `header[data-sb-top-bar="phone"]` is visible; otherwise `null` (never reports a trivial `0` on an un-scrolled page).
6. **`deadVoidGapPx === null || deadVoidGapPx <= 16`:** Active only when `window.innerWidth < 640` and visible `[data-sb-phone-tab-bar]:not([data-keyboard-hidden="true"])`, `[data-sb-frame="switchboard-shell"]`, and `main[data-sb-main]` are mounted; otherwise `null`. Measures `Math.max(0, Math.round(tabBox.top - Math.min(main.bottom, frame.bottom)))`.
7. **`scrollChainingTrapped !== true` and `scrollMechanism` parity:**
   - **Chromium & desktop WebKit (`!(engine === 'webkit' && isMobile)`):** Sends real `page.mouse.wheel(0, 320)` (`scrollMechanism: 'wheel'`) when `scrollable` (`scrollHeight > clientHeight + 40`) and fails if `afterScrollTop <= beforeScrollTop`.
   - **Mobile WebKit (`engine === 'webkit' && isMobile`):** Playwright refuses `mouse.wheel` in mobile WebKit, and programmatic `scrollBy` bypasses `overflow: hidden`, `touch-action` and `overscroll-behavior`. Mobile WebKit therefore uses `owner.scrollBy({ top: 320, behavior: 'instant' })` (`scrollMechanism: 'scrollBy'`) strictly to drive sticky-header checks and filmstrip scroll beats, and reports `scrollChainingTrapped: null` with `scrollChainingNote: 'not-observable-on-mobile-webkit'` (never false-green).
8. **`pageLoadCls === null || pageLoadCls <= 0.25`:** Core Web Vitals "Poor" cutoff (ignoring entries with `hadRecentInput === true`). WebKit omits `'layout-shift'` from `PerformanceObserver.supportedEntryTypes`, so WebKit reports `pageLoadCls: null` and `interactionCls: null` (never fake `0`).
9. **`framePacing.sampleCount > 0 && framePacing.p95FrameMs <= 120 && framePacing.worstFrameMs <= 300`:** 40 consecutive `requestAnimationFrame` deltas (`cpuThrottleRate: 4` on Chromium, `null` on WebKit) separating sustained 95th-percentile pacing (`p95FrameMs <= 120`, failing whenever `>= 3` of 40 frames exceed `120ms`) from the single-frame freeze ceiling (`worstFrameMs <= 300`, failing if even one frame freezes beyond `300ms`).
10. **`consoleErrors === 0`, `pageErrors === 0`, and `cspViolations === 0`:** Strict `style-src 'self'` CSP is preserved (never `bypassCSP`). Because Playwright `1.61.1`'s WebKit screenshot path (`shouldToggleStyleSheetToSyncAnimations`) briefly inserts an inline `<style>body {}</style>` to sync animations, the runner arms a strict 1-shot guard immediately around each WebKit `page.screenshot()` call matching only `violatedDirective === 'style-src-elem'`, `blockedURI === 'inline'`, `sourceFile === ''`, and the exact stylesheet refusal console message, and immediately disarms it in `finally`. Any other CSP event or console error fails the journey.
11. **`screenshots`:** All 4 beats (`01-before`, `02-mid-transition`, `03-settled`, `04-return`) written in order with distinct filenames and `byteLength > 0`.

12. **`webFontLoaded.interLoaded === true`** requires an Inter face with status `loaded`. A settled font set can include failed downloads. `loadedFamilies` lists normalized loaded names and `jetbrainsMonoLoaded` records the optional monospace face.
13. **`turnstileOverhangPx === null || turnstileOverhangPx <= 1`:** Active on `sign-in-landing` where the storyboard routes a same-origin CSP-safe `300px`-min-width flexible Turnstile stub (`/__ui-taste-turnstile-stub.css`, `[data-ui-taste-turnstile-stub]`) into `#sign-in-captcha`. Measures overhang past `[data-sb-view="sign-in-card"]` or the inner border of `[data-slot="card"]` so narrow-card regressions fail even when `horizontalOverflowPx` remains `0`.

### Advisory signals (surfaced in JSON and `storyboard-index.html`)

Never silently ignore advisory signals; evaluate them during visual critique:

- **`clsNeedsImprovement`:** `pageLoadCls !== null && pageLoadCls > 0.1` (Core Web Vitals "Needs Improvement" band).
- **`interactionCls`:** Layout shifts across the screenshot-free first (cold) transition pass (`null` on WebKit; shifts during the second screenshot-capture pass are drained separately and not merged into `interactionCls`).
- **`compactTouchTargets`** checks visible phone buttons, links and tabs below 640 px. It combines visual dimensions with the pixel dimensions of a generated, positioned `::after` and hit-tests one pixel inside each effective edge midpoint. A target below 44 × 44 px or a missed hit is flagged. Points covered by a different shell bar are skipped only when the control itself intersects that bar (scrolled underneath); a visible control whose hitbox falls under shell chrome still counts as a miss. Check the complete sorted `flaggedLabels` list, since only 12 examples show visual and effective sizes and `hitTestMisses`.
- **`mobileChromeDensity`** measures the first visible `data-sb-first-content` landmark in main or the sign-in card. `chromeRatio` divides `firstContentTopPx` by `viewportHeightPx`. A missing landmark leaves both position and ratio unknown. `orphanActionRows` counts the innermost wide rows with just one narrow control and no other visible text, excluding footers, status messages and dialogs. Density is null at widths of 640 px and up.
- **`framePacing.droppedFramesOver32Ms`, `effectiveFps`, `worstFrameMs`:** Frame smoothness details alongside `p95FrameMs`.
- **`copySlopFlags`:** Case-insensitive visible-text scan for `lorem ipsum`, `\bTODO:`, `\bundefined\b`, and `\bNaN\b`.

## Device emulation boundary

Playwright WebKit `iPhone 15 Pro` (`393×659`, `3×`, mobile UA) proves WebKit CSS, layout, typography/font-size and safe-area rendering locally against loopback `workerd` + D1. It does **not** observe:

- native touch scroll-chaining traps, `touch-action` blocking, or `overscroll-behavior` containment (mobile WebKit uses programmatic `scrollBy`),
- physical iOS Safari dynamic address-bar collapse, bottom toolbar transitions, or rubber-band overscroll,
- physical iOS software or hardware keyboard animation and `visualViewport` resize behavior,
- live hosted Cloudflare edge routing, real identity providers, physical authenticators, or live Central network behavior.

Report these limits explicitly whenever making a mobile UI claim.

## Screenshots-first UI design craft gate

The screenshots-first taste and craft checklist (inspection order, accepted-design fidelity, craft dimensions, Working vs Quality) lives only in [review-switchboard `ui-taste-review.md`](../../review-switchboard/references/ui-taste-review.md). This file owns how the frames are captured and measured; the rubric, hard-reject list and verdict template below grade them.

### Cmd+K focus and Enter: what each proof covers

- **This storyboard (`machines` and `security` journeys):** the phone's floating `⌘K` button (`Control+k` elsewhere) opens `combobox "Ask Switchboard"` and `Escape` folds it to `[data-agent-openness="folded"]`, captured in Chromium and WebKit frames. It does not click the desktop topbar trigger, type, or press Enter.
- **`agent-surface.host.e2e.test.ts`:** typed asks, Enter to progressive output, `Escape`, Stop and Retry, and approval grounding on both hosts at `1440 × 900` and `390 × 844` in Chromium ([agent surface](agent-surface.md)).
- **Neither:** a physical iOS software keyboard staying up after a button tap. State which activation paths (button tap, shortcut) the reported runs covered, and name any path no run covered as a gap.

### Approvals frames

In the `approvals` journey frames, check the queue rows and the selected card against [`ui-taste-review.md`](../../review-switchboard/references/ui-taste-review.md) dimension 6: short Session IDs, remaining time worded as time left, step-up action copy that matches the freshness state, no decided card listed as Waiting, and the seeded personal Switchboard Tool Portal approval (`01-before`: the `Portal` type pill — second after `All` — the caller-to-account/tool queue row, `Only you` badge and `Design` workspace chip; `03-settled`: `PortalApprovalCard` three-step rail on desktop / vertical spine on phone with personal lock node and folded arguments summary). The seeded journey shows only waiting approvals, so a change to decided or stale step-up states needs frames from a fixture that shows them.

## Verifier taste and flow critique rubric (6 axes)

Open `storyboard-index.html`, inspect the deciding full-resolution PNG frames for every scoped `engine × viewport × journey` cell (all 4 beats), and cross-check `ui-taste-report.json`. Grade each axis directly from observed frames:

1. **Spatial Continuity & Shell Anchoring**
   - Top bar, desktop rail, `PhoneBottomTabBar`, and safe-area gutters stay anchored across all 4 beats and after scroll.
   - No header drift, duplicate page titles, clipped bottom tabs, or exposed dark voids above the tab bar.
2. **Visual Hierarchy & Information Density**
   - Primary heading, status, and primary action read immediately at `360px`, `390px`/`393px`, `844×390`, and `1440×900`.
   - Cards, tables, badges, and spacing remain balanced without text collisions, ragged wrapping, or cramped columns.
3. **Motion, Scroll Rhythm & Settled State**
   - `01-before` → `02-mid-transition` → `03-settled` → `04-return` progresses cleanly with no jarring layout snaps (`pageLoadCls`, `clsNeedsImprovement`, `interactionCls`), ghost layers, unclosed overlays, or jerky scroll recovery (`p95FrameMs`, `droppedFramesOver32Ms`).
4. **Touch & Mobile Ergonomics**
   - App-mode viewport lock (`maximum-scale=1`, `user-scalable=no`) holds on phones while text inputs stay readable (`>= 12px`) and compact, primary tap controls stay reachable above the bottom tab bar, and `compactTouchTargets` are checked for crowding or accidental-tap risk on narrow phones.
5. **Copy Discipline & Anti-Slop**
   - Headings, actions, counts, and status lines are concise, legible, and truthful to the domain; zero mid-word email splits, zero unreadable truncations, zero raw internal leaks, and zero `copySlopFlags` (`lorem ipsum`, `TODO:`, `undefined`, `NaN`).
6. **Edge States & Honest Empty/Error Surfaces**
   - Check the empty passkey view (`/me`), populated lists (`/machines`, `/approvals`, `/people`, `/organization-admin`) and command surface (`Control+k`). Each should reflect its seeded state without broken containers, placeholder rows or blank panes.

## Hard-reject criteria

Do not mark UI quality `PASS` or ready whenever any of the following holds:

- Any automated hard-fail invariant fails (`verdict === 'FAIL'`).
- Any deciding cell lacks a current frame captured **after** the last edit that can change what renders (stale frames count as missing cells and keep the Quality verdict `UNKNOWN`).
- Any deciding frame shows clipped or overlapping labels/controls, broken alignment, an unintended dead void, a missing or duplicated shell landmark, or a state forbidden by the governing spec.
- A readable reskin or layout change structurally misses a visual reference named by the governing spec or an owner decision.
- A required pre-code visual or render gate was skipped, or an open reviewer UI defect remains unresolved.
- Visible copy contains placeholder slop (`lorem ipsum`, `TODO:`, `undefined`, `NaN`), raw technical error leaks, or mid-word email breaks.

## Separate working vs quality verdict template

Report **Working** and **Quality** verdicts separately. A Quality verdict of `UNKNOWN`, or a `FAIL` in any scoped cell, blocks UI readiness (`"working PASS, quality UNKNOWN"` — never `"UI ready"`).

```markdown
### UI Taste & Flow Verdict

- **Target commit:** `<sha>`
- **Command(s) & exit code(s):** `<exact commands + exit codes>`
- **Private evidence:** `<evidenceDir>` (`ui-taste-report.json`, `storyboard-index.html`, `<N>` PNG frames)
- **Working verdict:** `PASS` | `FAIL` — <automated telemetry summary: journeys passed/failed, hard-fail checks, CSP/console/page errors>
- **Quality verdict:** `PASS` | `FAIL` | `UNKNOWN` — <overall visual judgment across judged frames>
- **Missing cells (blocks UI readiness if non-empty):** `None` | `<engine / viewport / journey / beat list>`

#### 6-Axis Visual Critique
1. **Spatial Continuity & Shell Anchoring:** `PASS` | `FAIL` | `UNKNOWN` — <observed frame evidence>
2. **Visual Hierarchy & Information Density:** `PASS` | `FAIL` | `UNKNOWN` — <observed frame evidence>
3. **Motion, Scroll Rhythm & Settled State:** `PASS` | `FAIL` | `UNKNOWN` — <observed frame + CLS/RAF evidence>
4. **Touch & Mobile Ergonomics:** `PASS` | `FAIL` | `UNKNOWN` — <observed frame + compactTouchTargets evidence>
5. **Copy Discipline & Anti-Slop:** `PASS` | `FAIL` | `UNKNOWN` — <observed frame + copySlopFlags evidence>
6. **Edge States & Honest Empty/Error Surfaces:** `PASS` | `FAIL` | `UNKNOWN` — <observed frame evidence>

#### Advisory Signals & Coverage Limits
- **Advisories:** <`clsNeedsImprovement`, `interactionCls`, `compactTouchTargets`, `mobileChromeDensity`, `droppedFramesOver32Ms`, `copySlopFlags`>
- **Emulation & coverage limits:** WebKit `iPhone 15 Pro` emulation does not observe native touch scroll-chaining traps, physical iOS Safari address-bar collapse, hardware/software keyboard animation, or live hosted Cloudflare edge behavior; WebKit omits `'layout-shift'` (`null`).
```

## Evidence and cleanup

All artifacts are written directly inside `<evidenceDir>` (private mode `0700`; existing non-empty or group/world-accessible directories are refused):

- `ui-taste-report.json` (mode `0600`)
- `storyboard-index.html` (mode `0600`)
- `<engine>-<viewport>-<journey>-<beat>.png` (mode `0600`, 4 frames per journey)

Keep all reports, contact sheets and screenshots private and never commit them to Git. Every browser, local auth harness and stand-in Central server closes in `finally`. Remove `<evidenceDir>` after visual review. The host E2E test deletes its temporary directory when every case passes and prints its path on failure.
