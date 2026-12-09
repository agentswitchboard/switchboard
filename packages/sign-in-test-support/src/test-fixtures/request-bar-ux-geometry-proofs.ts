import { expect } from 'vitest';
import { z } from 'zod';

import type { MockComposerUpstream } from '#sign-in-test-support/test-fixtures/mock-composer-upstream';
import type { PlaywrightBrowserPage } from '#sign-in-test-support/test-fixtures/playwright-browser';

/** Saves a named screenshot when the scenario opts into capture; otherwise does nothing. */
export type CaptureProofScreenshot = (
	proof: PlaywrightBrowserPage,
	fileName: string,
) => Promise<void>;

/** `#2563EB` solid primary token as Chromium reports a computed background colour. */
const PRIMARY_SOLID_RGB = 'rgb(37, 99, 235)';
const PASSKEY_REMOVAL_REPERCUSSIONS =
	'You will no longer be able to sign in or confirm owner actions with this passkey.';
const HELD_STREAM_PROMPT = 'hold gated show stream';

const viewportSchema = z.object({ innerWidth: z.number(), innerHeight: z.number() });
const VIEWPORT_EXPRESSION = '({ innerWidth: window.innerWidth, innerHeight: window.innerHeight })';

const pageOverflowSchema = z.object({
	documentScrollWidth: z.number(),
	documentClientWidth: z.number(),
	passkeyListScrollWidth: z.number(),
	passkeyListClientWidth: z.number(),
});
const PAGE_OVERFLOW_EXPRESSION = `(() => {
	const passkeyList = document.querySelector('[aria-label="Passkey list"]');
	return {
		documentScrollWidth: document.documentElement.scrollWidth,
		documentClientWidth: document.documentElement.clientWidth,
		passkeyListScrollWidth: passkeyList === null ? 0 : passkeyList.scrollWidth,
		passkeyListClientWidth: passkeyList === null ? 0 : passkeyList.clientWidth,
	};
})()`;

async function expectViewport(
	proof: PlaywrightBrowserPage,
	expected: { readonly width: number; readonly height: number },
): Promise<void> {
	const viewport = await proof.evaluate(VIEWPORT_EXPRESSION, viewportSchema);
	expect(viewport).toEqual({ innerWidth: expected.width, innerHeight: expected.height });
}

async function expectNoHorizontalOverflow(proof: PlaywrightBrowserPage): Promise<void> {
	const overflow = await proof.evaluate(PAGE_OVERFLOW_EXPRESSION, pageOverflowSchema);
	expect(overflow.documentScrollWidth).toBeLessThanOrEqual(overflow.documentClientWidth);
	expect(overflow.passkeyListScrollWidth).toBeLessThanOrEqual(overflow.passkeyListClientWidth);
}

async function openSecurityPage(proof: PlaywrightBrowserPage, issuer: string): Promise<void> {
	const navigation = await proof.page.goto(`${issuer}/me`);
	expect(navigation?.status()).toBe(200);
	await proof.page.locator('[data-sb-view="request-bar"]').waitFor();
	await proof.page.getByText('YubiKey 5C Primary', { exact: true }).waitFor();
}

/**
 * Desktop 1280x840 Request Bar proofs on the Security page: focus on load, quick-chip inline
 * preview with the solid-blue CTA and backdrop return, the in-bar streaming shelf with Cancel,
 * and the two-stage passkey removal (arm, then repercussions dialog, then cancel).
 */
export async function proveDesktopRequestBarUx(input: {
	readonly proof: PlaywrightBrowserPage;
	readonly issuer: string;
	readonly upstream: MockComposerUpstream;
	readonly capture: CaptureProofScreenshot;
}): Promise<void> {
	const { proof, upstream, capture } = input;
	const { page } = proof;
	await openSecurityPage(proof, input.issuer);
	await expectViewport(proof, { width: 1280, height: 840 });
	await page.waitForFunction(
		() => document.activeElement?.getAttribute('aria-label') === 'Request Bar',
	);

	// Quick chip Option A: inline preview + explicit CTA, no navigation, backdrop click returns.
	const securityUrl = page.url();
	await page
		.locator('[data-sb-request-bar-chips]')
		.getByRole('button', { name: 'Approvals', exact: true })
		.click();
	const openApprovalsCta = page.getByRole('button', { name: 'Open Approvals page', exact: true });
	await openApprovalsCta.waitFor();
	await page.locator('[data-sb-page-stage="engaged"]').waitFor();
	expect(page.url()).toBe(securityUrl);
	expect(
		await openApprovalsCta.evaluate((element) => getComputedStyle(element).backgroundColor),
	).toBe(PRIMARY_SOLID_RGB);
	await capture(proof, 'desktop-1280-quick-chip-cta.png');
	await page.locator('[data-sb-page-backdrop]').click();
	await page.locator('[data-sb-page-stage="idle"]').waitFor();
	expect(await openApprovalsCta.count()).toBe(0);
	expect(page.url()).toBe(securityUrl);

	// Option 1 in-bar streaming: Cancel pill, open shelf and beam inside the bar, no detached box.
	const requestInput = page.getByLabel('Request Bar');
	const requestBarBox = page.locator('[data-sb-request-bar-box]');
	await requestInput.fill(HELD_STREAM_PROMPT);
	await requestInput.press('Enter');
	const cancelStream = requestBarBox.getByRole('button', { name: 'Cancel', exact: true });
	await cancelStream.waitFor();
	await requestBarBox.locator('.sb-bar-shelf[data-open="true"]').waitFor();
	await requestBarBox.getByRole('status').waitFor();
	expect(await requestBarBox.getByRole('status').textContent()).toContain(
		'Checking passkeys & approvals…',
	);
	expect(await requestBarBox.locator('.sb-bar-beam').count()).toBe(1);
	expect(await page.locator('[data-sb-view="request-bar"]').getByRole('status').count()).toBe(1);
	expect(await page.getByText('Composing view…').count()).toBe(0);
	await capture(proof, 'desktop-1280-streaming-shelf.png');

	const abortedComposeRequest = page.waitForEvent('requestfailed', (request) =>
		request.url().includes('/api/ui/compose'),
	);
	await cancelStream.click();
	const failedComposeRequest = await abortedComposeRequest;
	expect(failedComposeRequest.failure()?.errorText).toContain('ERR_ABORTED');
	expect(await requestInput.inputValue()).toBe(HELD_STREAM_PROMPT);
	await page.waitForFunction(
		() => document.activeElement?.getAttribute('aria-label') === 'Request Bar',
	);
	expect(await requestBarBox.locator('.sb-bar-shelf[data-open="true"]').count()).toBe(0);
	expect(await requestBarBox.getByRole('button', { name: 'Cancel', exact: true }).count()).toBe(0);
	// The held upstream response is already closed by the abort; releasing its gate lets it drain.
	upstream.releaseNextGate();

	// Two-stage passkey removal: tap 1 arms only, tap 2 opens the repercussions dialog.
	const passkeyList = page.getByRole('region', { name: 'Passkey list' });
	await passkeyList.getByRole('button', { name: 'Remove', exact: true }).first().click();
	const armedRemove = passkeyList.getByRole('button', { name: 'Confirm remove', exact: true });
	await armedRemove.waitFor();
	expect(await page.getByRole('alertdialog').count()).toBe(0);
	await capture(proof, 'desktop-1280-security-armed.png');
	await armedRemove.click();
	const removalDialog = page.getByRole('alertdialog');
	await removalDialog.waitFor();
	const removalDialogText = (await removalDialog.textContent()) ?? '';
	expect(removalDialogText).toContain('Remove passkey "');
	expect(removalDialogText).toContain(PASSKEY_REMOVAL_REPERCUSSIONS);
	await page.waitForFunction((): boolean => {
		const dialog = document.querySelector('[role="alertdialog"]');
		return dialog instanceof HTMLElement && getComputedStyle(dialog).opacity === '1';
	});
	await capture(proof, 'desktop-1280-security-dialog.png');
	await removalDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
	await removalDialog.waitFor({ state: 'detached' });
	expect(await passkeyList.getByRole('button', { name: 'Remove', exact: true }).count()).toBe(2);
}

const phoneSecurityLayoutSchema = z.object({
	headingCount: z.number(),
	securityHeadingWidth: z.number(),
	securityHeadingHeight: z.number(),
});
const PHONE_SECURITY_LAYOUT_EXPRESSION = `(() => {
	const heading = document.querySelector('[data-sb-view="security"] h1');
	const rect = heading === null ? null : heading.getBoundingClientRect();
	return {
		headingCount: document.querySelectorAll('h1').length,
		securityHeadingWidth: rect === null ? -1 : rect.width,
		securityHeadingHeight: rect === null ? -1 : rect.height,
	};
})()`;

const removeHitTestSchema = z.object({
	found: z.boolean(),
	buttonWidth: z.number(),
	buttonRight: z.number(),
	rowRight: z.number(),
	passkeyListRight: z.number(),
	probeX: z.number(),
	probeHitsRemove: z.boolean(),
});
/**
 * Probes 20px right of the first passkey Remove button's centre: inside its centred 44px hit
 * target but outside its visual box. `elementFromPoint` reaching the button proves Chromium does
 * not clip the target at the passkey list's inline-end edge.
 */
const REMOVE_HIT_TEST_EXPRESSION = `(() => {
	const passkeyList = document.querySelector('[aria-label="Passkey list"]');
	const removeButton = passkeyList === null ? null : passkeyList.querySelector('button[data-sb-confirm-phase]');
	if (passkeyList === null || removeButton === null) {
		return { found: false, buttonWidth: 0, buttonRight: 0, rowRight: 0, passkeyListRight: 0, probeX: 0, probeHitsRemove: false };
	}
	const buttonRect = removeButton.getBoundingClientRect();
	const row = removeButton.closest('li');
	const probeX = buttonRect.left + buttonRect.width / 2 + 20;
	const probeY = buttonRect.top + buttonRect.height / 2;
	const probed = document.elementFromPoint(probeX, probeY);
	return {
		found: true,
		buttonWidth: buttonRect.width,
		buttonRight: buttonRect.right,
		rowRight: row === null ? 0 : row.getBoundingClientRect().right,
		passkeyListRight: passkeyList.getBoundingClientRect().right,
		probeX,
		probeHitsRemove: probed !== null && removeButton.contains(probed),
	};
})()`;

/**
 * Phone 390x844 Security page proofs: one accessible but visually hidden h1, no ⌘K hint, no
 * horizontal overflow resting or armed, and an unclipped 44px Remove hit target at the list's
 * inline-end edge.
 */
export async function provePhoneSecurityUx(input: {
	readonly proof: PlaywrightBrowserPage;
	readonly issuer: string;
	readonly capture: CaptureProofScreenshot;
}): Promise<void> {
	const { proof, capture } = input;
	const { page } = proof;
	await openSecurityPage(proof, input.issuer);
	await expectViewport(proof, { width: 390, height: 844 });

	const layout = await proof.evaluate(PHONE_SECURITY_LAYOUT_EXPRESSION, phoneSecurityLayoutSchema);
	expect(layout.headingCount).toBe(1);
	expect(layout.securityHeadingWidth).toBeGreaterThanOrEqual(0);
	expect(layout.securityHeadingWidth).toBeLessThanOrEqual(1);
	expect(layout.securityHeadingHeight).toBeLessThanOrEqual(1);
	// Neither the Request Bar's hint nor the desktop top bar's ⌘K chip shows on a phone.
	expect(await page.locator('kbd', { hasText: '⌘K' }).filter({ visible: true }).count()).toBe(0);
	await expectNoHorizontalOverflow(proof);
	await capture(proof, 'phone-390-security-resting.png');

	const hitTest = await proof.evaluate(REMOVE_HIT_TEST_EXPRESSION, removeHitTestSchema);
	expect(hitTest.found).toBe(true);
	// The probe sits outside the visible button but within the list, and still reaches Remove.
	expect(hitTest.probeX).toBeGreaterThan(hitTest.buttonRight);
	expect(hitTest.probeX).toBeLessThanOrEqual(hitTest.passkeyListRight);
	expect(hitTest.rowRight).toBeLessThanOrEqual(hitTest.passkeyListRight);
	expect(hitTest.probeHitsRemove).toBe(true);

	const passkeyList = page.getByRole('region', { name: 'Passkey list' });
	await passkeyList.getByRole('button', { name: 'Remove', exact: true }).first().click();
	const armedRemove = passkeyList.getByRole('button', { name: 'Confirm remove', exact: true });
	await armedRemove.waitFor();
	expect(await page.getByRole('alertdialog').count()).toBe(0);
	await expectNoHorizontalOverflow(proof);
	await capture(proof, 'phone-390-security-armed.png');
	await page.keyboard.press('Escape');
	await armedRemove.waitFor({ state: 'detached' });
}
