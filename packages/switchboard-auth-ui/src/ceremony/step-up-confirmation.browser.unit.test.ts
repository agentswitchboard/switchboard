import { createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { StepUpConfirmationDialog, StepUpConfirmationForm } from './step-up-confirmation';

const PHONE_VIEWPORT = { width: 390, height: 844 } as const;
const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;

const mountedRoots: Root[] = [];

/** Mounts outside React's act() environment so real browser events drive every update. */
function mountInBrowser(element: ReactElement): HTMLElement {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	mountedRoots.push(root);
	flushSync(() => {
		root.render(element);
	});
	return container;
}

afterEach(async () => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
	await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
});

function requireElement(element: Element | null, description: string): HTMLElement {
	if (!(element instanceof HTMLElement)) throw new Error(`Expected ${description} to be rendered`);
	return element;
}

/** Waits for every running CSS animation (the step-up entrance scales) before measuring. */
async function settledAnimations(): Promise<void> {
	const finite = document
		.getAnimations()
		.filter((animation) => animation.effect?.getTiming().iterations !== Infinity);
	await Promise.all(finite.map((animation) => animation.finished));
}

/** One CSS rem in pixels, as the production stylesheet sets the root font size. */
function remPixels(): number {
	return Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
}

/**
 * The ceremony footer's geometry: the method switches share one row, and Cancel sits alone below
 * them, horizontally centered within `frame`.
 */
function expectSwitchRowAboveCenteredCancel(frame: HTMLElement): void {
	const switchRects = [...frame.querySelectorAll('[data-sb-step-up-switch]')].map((control) =>
		control.getBoundingClientRect(),
	);
	expect(switchRects.length).toBeGreaterThan(0);
	expect(new Set(switchRects.map((rect) => Math.round(rect.top))).size).toBe(1);
	const switchBottom = Math.max(...switchRects.map((rect) => rect.bottom));

	const cancelRect = requireElement(
		frame.querySelector('#step-up-cancel'),
		'the Cancel button',
	).getBoundingClientRect();
	expect(cancelRect.top).toBeGreaterThan(switchBottom);
	const frameRect = frame.getBoundingClientRect();
	const cancelCenter = cancelRect.left + cancelRect.width / 2;
	expect(Math.abs(cancelCenter - (frameRect.left + frameRect.width / 2))).toBeLessThanOrEqual(1);
	expect(cancelRect.left).toBeGreaterThanOrEqual(frameRect.left);
	expect(cancelRect.right).toBeLessThanOrEqual(frameRect.right);
}

/** The form inside a page-wide `max-w-5xl` column, as a sheet or ceremony page holds it. */
function formInWideColumn(): ReactElement {
	return createElement(
		'div',
		{ className: 'mx-auto w-full max-w-5xl' },
		createElement(StepUpConfirmationForm, {
			onConfirmPasskey: vi.fn(),
			onConfirmAppCode: vi.fn(),
			onConfirmRecoveryCode: vi.fn(),
			onCancel: vi.fn(),
		}),
	);
}

it.each([
	{ label: 'desktop', viewport: DESKTOP_VIEWPORT },
	{ label: 'phone', viewport: PHONE_VIEWPORT },
])(
	'keeps the step-up card compact and the app code as 3 — 3 fixed slots on $label',
	async ({ viewport }) => {
		await page.viewport(viewport.width, viewport.height);
		const container = mountInBrowser(formInWideColumn());
		const column = requireElement(container.firstElementChild, 'the wide column');
		const card = requireElement(container.querySelector('#step-up'), 'the step-up card');
		// `max-w-md`: 28rem at most, never the column's width.
		expect(card.getBoundingClientRect().width).toBeLessThanOrEqual(28 * remPixels() + 0.5);

		await userEvent.click(page.getByRole('button', { name: 'Use 6-digit code' }));
		await settledAnimations();
		const otp = requireElement(container.querySelector('[data-slot="otp-input"]'), 'the OTP input');
		const slots = [...otp.querySelectorAll('[data-slot="otp-slot"]')].map((slot) =>
			slot.getBoundingClientRect(),
		);
		const groups = [...otp.querySelectorAll('[data-slot="otp-group"]')].map((group) =>
			group.getBoundingClientRect(),
		);

		// Six equal fixed-size slots (`w-11 h-12`), in two groups split by a gap; never stretched.
		expect(slots).toHaveLength(6);
		for (const slot of slots) {
			expect(slot.width).toBeCloseTo(2.75 * remPixels(), 0);
			expect(slot.height).toBeCloseTo(3 * remPixels(), 0);
		}
		// Password managers must not stamp their icon over the last slot.
		const hiddenInput = requireElement(otp.querySelector('input'), 'the hidden OTP input');
		expect(hiddenInput.getAttribute('data-1p-ignore')).toBe('true');
		expect(hiddenInput.getAttribute('data-lpignore')).toBe('true');
		expect(hiddenInput.getAttribute('autocomplete')).toBe('one-time-code');
		expect(groups).toHaveLength(2);
		const [firstGroup, secondGroup] = groups;
		expect((secondGroup?.left ?? 0) - (firstGroup?.right ?? 0)).toBeGreaterThan(remPixels());
		const otpBox = otp.getBoundingClientRect();
		const cardBox = card.getBoundingClientRect();
		expect(otpBox.width).toBeLessThan(cardBox.width);
		expect(otpBox.left).toBeGreaterThanOrEqual(cardBox.left);
		expect(otpBox.right).toBeLessThanOrEqual(cardBox.right);
		// On a wide page the card stays narrower than the column; on a 390px phone `max-w-md` fills
		// it, never wider.
		const columnSpare = column.getBoundingClientRect().width - cardBox.width;
		expect(columnSpare).toBeGreaterThanOrEqual(viewport === DESKTOP_VIEWPORT ? 1 : 0);
		expect(document.documentElement.scrollWidth - window.innerWidth).toBeLessThanOrEqual(0);

		// The method switches share one row; Cancel sits centered beneath them, on a phone too.
		expect(card.querySelectorAll('[data-sb-step-up-switch]')).toHaveLength(2);
		expectSwitchRowAboveCenteredCancel(card);
	},
);

it('opens the step-up as a compact dialog with one heading and no stacked forms', async () => {
	mountInBrowser(
		createElement(StepUpConfirmationDialog, {
			open: true,
			onOpenChange: vi.fn(),
			heading: 'Confirm your session decision',
			description: 'Confirm approving session admission in release-lab.',
			onConfirmPasskey: vi.fn(),
			onConfirmAppCode: vi.fn(),
			onConfirmRecoveryCode: vi.fn(),
		}),
	);
	const dialog = page.getByRole('alertdialog');
	await expect.element(dialog).toBeVisible();
	await expect.element(dialog.getByText('Confirm your session decision')).toBeVisible();

	const content = requireElement(
		document.querySelector('[data-slot="alert-dialog-content"]'),
		'the dialog content',
	);
	expect(content.getBoundingClientRect().width).toBeLessThanOrEqual(28 * remPixels() + 0.5);
	expect(document.querySelectorAll('#step-up-heading')).toHaveLength(1);
	expect(content.querySelectorAll('h2')).toHaveLength(1);
	expect(content.querySelector('#step-up-passkey')).not.toBeNull();
	expect(content.querySelector('#step-up-app')).toBeNull();
	expect(content.querySelector('#step-up-recovery')).toBeNull();

	await userEvent.click(dialog.getByRole('button', { name: 'Use 6-digit code' }));
	expect(content.querySelector('#step-up-passkey')).toBeNull();
	expect(content.querySelector('#step-up-app')).not.toBeNull();
	expect(content.querySelector('#step-up-recovery')).toBeNull();

	await settledAnimations();
	expectSwitchRowAboveCenteredCancel(content);
});

it('fits the step-up dialog on a 390px phone: no overflow, the app code and inline error inside it, Cancel centered below the switches', async () => {
	await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
	mountInBrowser(
		createElement(StepUpConfirmationDialog, {
			open: true,
			onOpenChange: vi.fn(),
			heading: 'Confirm your session decision',
			description: 'Confirm approving session admission in release-lab.',
			errorMessage: "Passkey didn't complete — enter a code or try again.",
			activeMethod: 'app',
			onActiveMethodChange: vi.fn(),
			onConfirmPasskey: vi.fn(),
			onConfirmAppCode: vi.fn(),
			onConfirmRecoveryCode: vi.fn(),
		}),
	);
	await expect.element(page.getByRole('alertdialog')).toBeVisible();
	await settledAnimations();

	const content = requireElement(
		document.querySelector('[data-slot="alert-dialog-content"]'),
		'the dialog content',
	);
	const contentBox = content.getBoundingClientRect();
	expect(document.documentElement.scrollWidth - window.innerWidth).toBeLessThanOrEqual(0);
	expect(contentBox.left).toBeGreaterThanOrEqual(0);
	expect(contentBox.right).toBeLessThanOrEqual(window.innerWidth);

	// All six app-code slots sit inside the dialog.
	const slots = [...content.querySelectorAll('[data-slot="otp-slot"]')].map((slot) =>
		slot.getBoundingClientRect(),
	);
	expect(slots).toHaveLength(6);
	for (const slot of slots) {
		expect(slot.left).toBeGreaterThanOrEqual(contentBox.left);
		expect(slot.right).toBeLessThanOrEqual(contentBox.right);
	}

	// The error is quiet inline text inside the dialog, not a boxed alert.
	const error = requireElement(content.querySelector('#step-up-error'), 'the step-up error');
	expect(error.tagName).toBe('P');
	expect(error.getAttribute('role')).toBe('alert');
	expect(error.getAttribute('data-slot')).toBe('field-error');
	const errorBox = error.getBoundingClientRect();
	expect(errorBox.left).toBeGreaterThanOrEqual(contentBox.left);
	expect(errorBox.right).toBeLessThanOrEqual(contentBox.right);
	expect(error.scrollWidth).toBeLessThanOrEqual(error.clientWidth);

	// `Recovery code` · `Passkey` on one row; `Cancel` centered beneath them.
	expect(
		[...content.querySelectorAll('[data-sb-step-up-switch]')].map((control) => control.textContent),
	).toEqual(['Recovery code', 'Passkey']);
	expectSwitchRowAboveCenteredCancel(content);
});
