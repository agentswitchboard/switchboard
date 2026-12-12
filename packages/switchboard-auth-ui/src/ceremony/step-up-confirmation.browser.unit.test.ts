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
 * The ceremony footer's geometry: one hairline row inside `frame`, the method switches at its left
 * end and Cancel at its right end, all on the same line.
 */
function expectOneFooterRowWithCancelRight(frame: HTMLElement): void {
	const footerRect = requireElement(
		frame.querySelector('[data-sb-step-up-footer]'),
		'the step-up footer',
	).getBoundingClientRect();
	const switchRects = [...frame.querySelectorAll('[data-sb-step-up-switch]')].map((control) =>
		control.getBoundingClientRect(),
	);
	const cancelRect = requireElement(
		frame.querySelector('#step-up-cancel'),
		'the Cancel button',
	).getBoundingClientRect();
	expect(switchRects.length).toBeGreaterThan(0);

	// One line: every control shares Cancel's vertical centre.
	const cancelMiddle = cancelRect.top + cancelRect.height / 2;
	for (const rect of switchRects) {
		expect(Math.abs(rect.top + rect.height / 2 - cancelMiddle)).toBeLessThanOrEqual(1);
	}
	// The switches start the row and Cancel ends it, with nothing overlapping.
	expect(
		Math.abs(Math.min(...switchRects.map((rect) => rect.left)) - footerRect.left),
	).toBeLessThanOrEqual(1);
	expect(Math.abs(cancelRect.right - footerRect.right)).toBeLessThanOrEqual(1);
	expect(Math.max(...switchRects.map((rect) => rect.right))).toBeLessThan(cancelRect.left);
	const frameRect = frame.getBoundingClientRect();
	expect(footerRect.left).toBeGreaterThanOrEqual(frameRect.left);
	expect(footerRect.right).toBeLessThanOrEqual(frameRect.right);
}

/** The dialog shows exactly one brand icon: its 44px ceremony mark, badged with the method. */
function expectOneCeremonyMark(content: HTMLElement, methodIconClass: string): void {
	expect(content.querySelectorAll('[data-slot="switchboard-brand-icon"]')).toHaveLength(1);
	const mark = requireElement(content.querySelector('[data-slot="ceremony-mark"]'), 'the mark');
	expect(mark.getBoundingClientRect().width).toBeCloseTo(2.75 * remPixels(), 0);
	expect(mark.getBoundingClientRect().height).toBeCloseTo(2.75 * remPixels(), 0);
	const badge = requireElement(
		mark.querySelector('[data-slot="ceremony-mark-badge"]'),
		'the mark badge',
	);
	expect(badge.querySelector(`svg.${methodIconClass}`)).not.toBeNull();
	// The badge sits on the mark's bottom-right corner.
	const markRect = mark.getBoundingClientRect();
	const badgeRect = badge.getBoundingClientRect();
	expect(badgeRect.right).toBeGreaterThan(markRect.right);
	expect(badgeRect.bottom).toBeGreaterThan(markRect.bottom);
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

		// The method switches and Cancel share one footer row, on a phone too.
		expect(card.querySelectorAll('[data-sb-step-up-switch]')).toHaveLength(2);
		expectOneFooterRowWithCancelRight(card);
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
	await settledAnimations();
	expectOneCeremonyMark(content, 'lucide-fingerprint');

	await userEvent.click(dialog.getByRole('button', { name: 'Use 6-digit code' }));
	expect(content.querySelector('#step-up-passkey')).toBeNull();
	expect(content.querySelector('#step-up-app')).not.toBeNull();
	expect(content.querySelector('#step-up-recovery')).toBeNull();

	await settledAnimations();
	// The mark's badge follows the method switch.
	expectOneCeremonyMark(content, 'lucide-shield-check');
	expectOneFooterRowWithCancelRight(content);
});

it.each([
	{ inserted: '123 456', confirmedCode: '123456' },
	{ inserted: 'abc12-34', confirmedCode: null },
])(
	'confirms the app code from a formatted insertion "$inserted" only once all six digits arrive',
	async ({ inserted, confirmedCode }) => {
		const onConfirmAppCode = vi.fn();
		mountInBrowser(
			createElement(StepUpConfirmationForm, {
				activeMethod: 'app',
				onConfirmAppCode,
				onConfirmRecoveryCode: vi.fn(),
			}),
		);

		// `fill` inserts through the browser, as an autofilled or typed code does.
		await userEvent.fill(page.getByLabelText('App code'), inserted);

		if (confirmedCode === null) expect(onConfirmAppCode).not.toHaveBeenCalled();
		else expect(onConfirmAppCode).toHaveBeenCalledExactlyOnceWith(confirmedCode);
	},
);

/** The open step-up dialog with spies on both ways it reports a dismissal. */
function mountStepUpDialog(pendingMethod: 'app' | null): {
	readonly onCancel: ReturnType<typeof vi.fn>;
	readonly onOpenChange: ReturnType<typeof vi.fn>;
} {
	const onCancel = vi.fn();
	const onOpenChange = vi.fn();
	mountInBrowser(
		createElement(StepUpConfirmationDialog, {
			open: true,
			onOpenChange,
			onCancel,
			pendingMethod,
			activeMethod: 'app',
			onActiveMethodChange: vi.fn(),
			onConfirmAppCode: vi.fn(),
			onConfirmRecoveryCode: vi.fn(),
		}),
	);
	return { onCancel, onOpenChange };
}

/** A press and release on the backdrop's top-left corner, well outside the centered popup. */
async function pressBackdrop(): Promise<void> {
	const backdrop = requireElement(
		document.querySelector('[data-slot="alert-dialog-overlay"]'),
		'the dialog backdrop',
	);
	await userEvent.click(backdrop, { position: { x: 8, y: 8 } });
}

it('dismisses the idle step-up dialog as a cancel on Escape and on Cancel, but never on a backdrop press', async () => {
	const backdropRun = mountStepUpDialog(null);
	await expect.element(page.getByRole('alertdialog')).toBeVisible();
	await pressBackdrop();
	expect(backdropRun.onCancel).not.toHaveBeenCalled();
	expect(backdropRun.onOpenChange).not.toHaveBeenCalled();
	await expect.element(page.getByRole('alertdialog')).toBeVisible();

	await userEvent.keyboard('{Escape}');
	expect(backdropRun.onCancel).toHaveBeenCalledOnce();
	expect(backdropRun.onOpenChange).toHaveBeenCalledExactlyOnceWith(false);

	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
	const cancelRun = mountStepUpDialog(null);
	await userEvent.click(page.getByRole('button', { name: 'Cancel' }));
	expect(cancelRun.onCancel).toHaveBeenCalledOnce();
	expect(cancelRun.onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
});

it('keeps the step-up dialog open on Escape, Cancel and a backdrop press while a confirmation is in flight', async () => {
	const { onCancel, onOpenChange } = mountStepUpDialog('app');
	const dialog = page.getByRole('alertdialog');
	await expect.element(dialog).toBeVisible();
	const cancel = page.getByRole('button', { name: 'Cancel' });
	await expect.element(cancel).toBeDisabled();

	await userEvent.keyboard('{Escape}');
	await userEvent.click(cancel, { force: true });
	await pressBackdrop();

	expect(onCancel).not.toHaveBeenCalled();
	expect(onOpenChange).not.toHaveBeenCalled();
	await expect.element(dialog).toBeVisible();
});

it('fits the step-up dialog on a 390px phone: no overflow, one ceremony mark, the app code and notice inside it, one footer row', async () => {
	await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
	mountInBrowser(
		createElement(StepUpConfirmationDialog, {
			open: true,
			onOpenChange: vi.fn(),
			heading: 'Confirm your session decision',
			description: 'Confirm approving session admission in release-lab.',
			errorMessage: "Passkey didn't complete — use a code or retry.",
			noticeTone: 'warning',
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

	// No wordmark stacked over the header: the 44px mark, badged with the app-code icon, is all.
	expectOneCeremonyMark(content, 'lucide-shield-check');

	// The passkey fallback is a calm notice (neutral box, amber icon) inside the dialog.
	const error = requireElement(content.querySelector('#step-up-error'), 'the step-up error');
	expect(error.tagName).toBe('P');
	expect(error.getAttribute('role')).toBe('alert');
	expect(error.getAttribute('data-slot')).toBe('field-error');
	expect(error.getAttribute('data-sb-notice-tone')).toBe('warning');
	const errorIcon = error.querySelector('svg');
	if (!(errorIcon instanceof SVGElement))
		throw new Error('Expected the notice icon to be rendered');
	expect(getComputedStyle(errorIcon).color).not.toBe(getComputedStyle(error).color);
	const errorBox = error.getBoundingClientRect();
	expect(errorBox.left).toBeGreaterThanOrEqual(contentBox.left);
	expect(errorBox.right).toBeLessThanOrEqual(contentBox.right);
	expect(error.scrollWidth).toBeLessThanOrEqual(error.clientWidth);

	// `Recovery code` · `Passkey` at the left of one footer row; `Cancel` at its right.
	expect(
		[...content.querySelectorAll('[data-sb-step-up-switch]')].map((control) => control.textContent),
	).toEqual(['Recovery code', 'Passkey']);
	expectOneFooterRowWithCancelRight(content);
});
