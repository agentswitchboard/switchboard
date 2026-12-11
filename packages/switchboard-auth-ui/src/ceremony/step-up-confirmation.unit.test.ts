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
	'frames the $surface surface as one compact card with its switches together and Cancel in its own row beneath',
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
		const switches = [...(section?.querySelectorAll('[data-sb-step-up-switch]') ?? [])];
		expect(switches.map((button) => button.textContent)).toEqual(['Recovery code', 'Passkey']);
		const switchRow = switches[0]?.parentElement;
		expect(switches.every((button) => button.parentElement === switchRow)).toBe(true);
		expect(switchRow?.className.split(/\s+/u)).toContain('justify-center');
		// Outline method switches: a visible border on a transparent fill.
		for (const button of switches) {
			expect(button.className.split(/\s+/u)).toEqual(
				expect.arrayContaining(['border-border', 'bg-transparent']),
			);
		}

		// Cancel sits alone in a separate centered row after the switches, never beside them.
		const cancelRow = document.getElementById('step-up-cancel')?.parentElement;
		expect(cancelRow).toBeInstanceOf(HTMLElement);
		expect(cancelRow).not.toBe(switchRow);
		expect(cancelRow?.querySelectorAll('[data-sb-step-up-switch]')).toHaveLength(0);
		expect(cancelRow?.className.split(/\s+/u)).toContain('justify-center');
		expect(switchRow?.nextElementSibling).toBe(cancelRow);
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
