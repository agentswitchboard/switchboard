// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { StepUpConfirmationForm, type StepUpConfirmationFormProps } from './step-up-confirmation';

afterEach(cleanup);

/** Which of the three method forms are on the page right now. */
function shownMethods(): readonly string[] {
	return ['step-up-passkey', 'step-up-app', 'step-up-recovery'].filter(
		(id) => document.getElementById(id) !== null,
	);
}

function renderForm(overrides: Partial<StepUpConfirmationFormProps> = {}): {
	readonly onConfirmAppCode: ReturnType<typeof vi.fn>;
	readonly onConfirmRecoveryCode: ReturnType<typeof vi.fn>;
} {
	const onConfirmAppCode = vi.fn();
	const onConfirmRecoveryCode = vi.fn();
	render(
		createElement(StepUpConfirmationForm, {
			onConfirmPasskey: vi.fn(),
			onConfirmAppCode,
			onConfirmRecoveryCode,
			onCancel: vi.fn(),
			...overrides,
		}),
	);
	return { onConfirmAppCode, onConfirmRecoveryCode };
}

it('discloses one method at a time: the passkey first, then the app code, then a recovery code', () => {
	const { onConfirmRecoveryCode } = renderForm();
	expect(shownMethods()).toEqual(['step-up-passkey']);
	expect(screen.queryByRole('button', { name: 'Passkey' })).toBeNull();

	fireEvent.click(screen.getByRole('button', { name: 'Use 6-digit code' }));
	expect(shownMethods()).toEqual(['step-up-app']);
	expect(screen.getByRole('button', { name: 'Passkey' })).toBeTruthy();

	fireEvent.click(screen.getByRole('button', { name: 'Recovery code' }));
	expect(shownMethods()).toEqual(['step-up-recovery']);
	expect(screen.getByRole('button', { name: '6-digit code' })).toBeTruthy();
	fireEvent.change(screen.getByPlaceholderText('Saved recovery code'), {
		target: { value: ' abcd-efgh ' },
	});
	const recoveryForm = document.getElementById('step-up-recovery');
	expect(recoveryForm).not.toBeNull();
	if (recoveryForm !== null) fireEvent.submit(recoveryForm);
	expect(onConfirmRecoveryCode).toHaveBeenCalledExactlyOnceWith('abcd-efgh');

	fireEvent.click(screen.getByRole('button', { name: 'Passkey' }));
	expect(shownMethods()).toEqual(['step-up-passkey']);
});

it('starts on the app code, with no way back to a passkey, when none is offered', () => {
	const { onConfirmAppCode } = renderForm({ showPasskeyOption: false });
	expect(shownMethods()).toEqual(['step-up-app']);
	expect(screen.queryByRole('button', { name: 'Passkey' })).toBeNull();

	fireEvent.change(screen.getByLabelText('App code'), { target: { value: '123456' } });
	expect(onConfirmAppCode).toHaveBeenCalledExactlyOnceWith('123456');
});

it('shows the method its caller chooses and reports each switch to it', () => {
	const onActiveMethodChange = vi.fn();
	renderForm({ activeMethod: 'app', onActiveMethodChange });
	expect(shownMethods()).toEqual(['step-up-app']);

	fireEvent.click(screen.getByRole('button', { name: 'Passkey' }));
	// The caller owns the method: the form reports the switch and keeps showing what it was given.
	expect(onActiveMethodChange).toHaveBeenCalledExactlyOnceWith('passkey');
	expect(shownMethods()).toEqual(['step-up-app']);
});

it.each([
	{ surface: undefined, background: 'bg-card' },
	{ surface: 'recessed', background: 'bg-input' },
] as const)(
	'frames the $surface surface as one compact card with one footer: icon switches on the left, Cancel on the right',
	({ surface, background }) => {
		renderForm({ activeMethod: 'app', ...(surface === undefined ? {} : { surface }) });
		const section = document.getElementById('step-up');
		const classes = section?.className.split(/\s+/u) ?? [];
		expect(classes).toEqual(
			expect.arrayContaining([
				'max-w-md',
				'rounded-xl',
				'border',
				'border-border-strong',
				background,
			]),
		);

		// One hairline footer holds both the method switches and Cancel, at its two ends.
		const footer = section?.querySelector('[data-sb-step-up-footer]');
		expect(footer?.className.split(/\s+/u)).toEqual(
			expect.arrayContaining(['justify-between', 'border-t', 'border-border-subtle']),
		);
		const switches = [...(footer?.querySelectorAll('[data-sb-step-up-switch]') ?? [])];
		expect(switches.map((button) => button.textContent)).toEqual(['Recovery code', 'Passkey']);
		const switchGroup = switches[0]?.parentElement;
		expect(switches.every((button) => button.parentElement === switchGroup)).toBe(true);
		expect(footer?.firstElementChild).toBe(switchGroup);
		expect(footer?.lastElementChild).toBe(document.getElementById('step-up-cancel'));

		// Outline method switches, each with its method's icon.
		for (const button of switches) {
			expect(button.className.split(/\s+/u)).toEqual(
				expect.arrayContaining(['border-border', 'bg-transparent']),
			);
		}
		expect(switches[0]?.querySelector('svg.lucide-key-round')).not.toBeNull();
		expect(switches[1]?.querySelector('svg.lucide-fingerprint')).not.toBeNull();
	},
);

it.each([
	{
		label: 'a passkey that did not complete',
		errorMessage: "Passkey didn't complete — use a code or retry.",
		noticeTone: 'warning',
		expectedTone: 'warning',
		boxClass: 'bg-muted/40',
		iconClass: 'text-warning',
	},
	{
		label: 'a refusal that mentions a passkey without an explicit tone',
		errorMessage: "This passkey isn't registered.",
		noticeTone: undefined,
		expectedTone: 'destructive',
		boxClass: 'bg-destructive-tint',
		iconClass: 'text-destructive',
	},
	{
		label: 'a refused code',
		errorMessage: "That code wasn't accepted. Check the code and try again, or cancel.",
		noticeTone: undefined,
		expectedTone: 'destructive',
		boxClass: 'bg-destructive-tint',
		iconClass: 'text-destructive',
	},
	{
		label: 'an explicit tone',
		errorMessage: "Couldn't confirm right now. Try again, or cancel.",
		noticeTone: 'warning',
		expectedTone: 'warning',
		boxClass: 'bg-muted/40',
		iconClass: 'text-warning',
	},
] as const)(
	'shows $label as one calm $expectedTone notice',
	({ errorMessage, noticeTone, expectedTone, boxClass, iconClass }) => {
		renderForm({
			activeMethod: 'app',
			errorMessage,
			...(noticeTone === undefined ? {} : { noticeTone }),
		});

		const notice = document.getElementById('step-up-error');
		expect(notice?.getAttribute('role')).toBe('alert');
		expect(notice?.getAttribute('data-sb-notice-tone')).toBe(expectedTone);
		expect(notice?.textContent).toBe(errorMessage);
		expect(notice?.className.split(/\s+/u)).toContain(boxClass);
		expect(notice?.querySelector('svg')?.getAttribute('class')?.split(/\s+/u)).toContain(iconClass);
	},
);

it('drops its own frame and heading when embedded in a dialog that names it', () => {
	renderForm({ embedded: true });
	const section = document.getElementById('step-up');
	expect(section).not.toBeNull();
	expect(section?.className.split(/\s+/u)).not.toContain('border');
	expect(document.getElementById('step-up-heading')).toBeNull();
	expect(section?.querySelector('h2')).toBeNull();
});
