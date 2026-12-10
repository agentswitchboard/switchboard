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

		// Six equal fixed-size slots, in two groups split by a gap; never stretched to the column.
		expect(slots).toHaveLength(6);
		for (const slot of slots) {
			expect(slot.width).toBeCloseTo(2.5 * remPixels(), 0);
			expect(slot.height).toBeCloseTo(2.75 * remPixels(), 0);
		}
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

		// The method switches and Cancel share one row, never wrapping, on a phone too.
		const footerTops = [...card.querySelectorAll('[data-sb-step-up-switch], #step-up-cancel')].map(
			(control) => Math.round(control.getBoundingClientRect().top),
		);
		expect(footerTops).toHaveLength(3);
		expect(new Set(footerTops).size).toBe(1);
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
});

it('fits the step-up dialog on a 390px phone: no overflow, the app code inside it and its footer on one row', async () => {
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

	// `Recovery code` · `Passkey` · `Cancel` share one row.
	const footer = [...content.querySelectorAll('[data-sb-step-up-switch], #step-up-cancel')];
	expect(footer.map((control) => control.textContent)).toEqual([
		'Recovery code',
		'Passkey',
		'Cancel',
	]);
	const footerTops = footer.map((control) => Math.round(control.getBoundingClientRect().top));
	expect(new Set(footerTops).size).toBe(1);
});
