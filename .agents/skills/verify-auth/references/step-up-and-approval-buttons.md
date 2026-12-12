# Step-up confirmation and approval buttons

Verification for the step-up confirmation (`StepUpConfirmationForm`, `StepUpConfirmationDialog`), its one-time-code input (`OtpInput`), and the approval decision buttons (`ConfirmActionButton`, `ArmedActionButton`) on every approval card. Real Chromium covers native input, dismissal and layout; jsdom and Hegel cover values, events, colors and arming histories. No exploration drives these surfaces yet (see Known limits).

## Expected results

- **Step-up.** One method shows at a time: a passkey first where one is offered, then a 6-digit app code, then a recovery code. The app code keeps the first six ASCII digits of whatever is typed, pasted or filled (`123 456` and `123-456` confirm `123456`; `abc12-34` is `1234` and does not confirm). In the dialog, Escape and Cancel dismiss as a cancel; a press on the backdrop never dismisses (an alert dialog, so a stray click keeps a half-typed code); while a confirmation is in flight nothing dismisses it.
- **Approval buttons (Option A, owner decision 2026-12-11).**
  - Routine approvals (`Allow once`, `Approve admission`, `Approve join`, `Approve login`) rest tinted green (`positive`); `Approve admission` arms to solid blue.
  - The timed secondary allow (`Allow for 10 min`) is a transparent green outline (`positive-outline`, `tone="positive"`).
  - `Approve full access` rests tinted amber (`warning`) and arms to solid amber (`warning-solid`).
  - Refusals (`Decline`, `Deny`) are a transparent red outline (`destructive-outline`, `tone="destructive"`) that arms and settles (`Declined`, `Denied`) in tinted red (`destructive`). `Cancel` stays quiet and neutral.
  - The stop (`Abort turn`, `Abort`) sits far left as a tinted red button (`destructive`, `tone="destructive"`) with a filled square icon.
- **Arming.** A first press arms (after the arm delay, at once for 0 ms); presses while arming do nothing; only a press while armed confirms. Escape, an outside press, focus leaving, or becoming disabled or pending disarms, and a cancelled arm never arms later.

## What it proves

- **Chromium (`packages/switchboard-auth-ui/src/ceremony/step-up-confirmation.browser.unit.test.ts`).** Compact card and dialog anatomy on desktop and a 390 px phone; six fixed `3 — 3` code slots; the inline error and footer geometry; a formatted code filled into the real input confirms only once six digits arrive; Escape and Cancel cancel the idle dialog, a backdrop press does not, and none of the three dismisses while pending.
- **Chromium (`packages/switchboard-ui/src/primitives-browser-states.browser.unit.test.ts`).** `OtpInput` keeps every digit of formatted text inserted through the native input (a native `maxLength` would cut it first) and normalizes a real clipboard paste; a confirmed or sibling `ConfirmActionButton` refuses clicks and keyboard activation.
- **Chromium (`packages/switchboard-auth-ui/src/approvals/approvals-browser-states.browser.unit.test.ts`).** Option A's computed looks on a tool approval: `Decline` and `Allow for 10 min` have no fill but a visible border, `Abort turn` and `Allow once` are filled; `Decline` shares `Abort turn`'s red text and `Allow for 10 min` shares `Allow once`'s green; `Abort turn` carries `Allow once`'s weight and `Decline` is lighter. The suite also covers long content, empty, filter, keyboard and busy states.
- **Values and events (`packages/switchboard-ui/src/ui/otp-input.hegel.unit.test.ts`).** Generated changes, pastes and clears with spaces, hyphens, tabs, letters, other numerals and astral text across lengths 1 to 8: value, visible slots, `onChange` and `onComplete` agree with a code-point rule written in the test. jsdom does not apply native input limits; the Chromium cases above own that boundary.
- **Arming and colors (`packages/switchboard-ui/src/ui/armed-action-button.unit.test.ts`, `armed-action-button.hegel.unit.test.ts`).** Example cases for each delay, disarm and settle path; generated press, clock, Escape, blur, outside-press, disable and pending histories against an independent arming model; every tone, state and caller variant of `ConfirmActionButton` against a literal class table.
- **Cards (`packages/switchboard-auth-ui/src/approvals/session-action-approval-card.unit.test.ts`, `session-join-approval-card.unit.test.ts`, `m2-approvals.unit.test.ts`, `packages/switchboard-auth-ui/src/ceremony/step-up-confirmation.unit.test.ts`).** Option A resting, armed and confirmed looks on each card (the red outline refusal settling tinted red, the green outline timed allow, the tinted red stop with its square icon), and the step-up's one-method disclosure.

## Entry points

Run from the repository root after `pnpm install --frozen-lockfile` and `pnpm build` (the auth UI imports the built `switchboard-ui`):

```sh
pnpm exec vitest run --config vitest.config.ts --project browser \
  packages/switchboard-auth-ui/src/ceremony/step-up-confirmation.browser.unit.test.ts \
  packages/switchboard-ui/src/primitives-browser-states.browser.unit.test.ts \
  packages/switchboard-auth-ui/src/approvals/approvals-browser-states.browser.unit.test.ts
pnpm exec vitest run --config vitest.config.ts --project unit \
  packages/switchboard-ui/src/ui/otp-input.hegel.unit.test.ts \
  packages/switchboard-ui/src/ui/armed-action-button.unit.test.ts \
  packages/switchboard-ui/src/ui/armed-action-button.hegel.unit.test.ts \
  packages/switchboard-auth-ui/src/ceremony/step-up-confirmation.unit.test.ts \
  packages/switchboard-auth-ui/src/approvals/session-action-approval-card.unit.test.ts \
  packages/switchboard-auth-ui/src/approvals/session-join-approval-card.unit.test.ts \
  packages/switchboard-auth-ui/src/approvals/m2-approvals.unit.test.ts
```

The Hegel suites run a fixed seed with the example database disabled, and fail when a generated class (for example a confirmation, a disarm from armed, or a completing code) is never reached.

## Known limits

- **No exploration (open).** Bombadil's approvals fixture renders the cards without a step-up controller, and its properties read counts, terminal locks and filters, not colors or arming phases. Nothing explores step-up method switching, formatted codes, pending dismissal or retry, or requires witnesses for an armed full-access button, a red-tinted Decline receipt, or a disarm and re-arm. Adding those surfaces, predicates and known-wrong runs is open; see [Bombadil UI exploration](bombadil-ui-exploration.md).
- `fill` and keyboard paste are browser text insertion and clipboard shortcuts, not operating-system one-time-code autofill or a phone keyboard; those are not exercised.
- The passkey ceremony itself is covered by [passkey sign-in](passkey-sign-in.md), not here. All step-up and card cases use controlled callbacks, not live Central.
