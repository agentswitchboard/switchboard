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
	'frames the $surface surface as one compact card with its switches and Cancel on one row',
	({ surface, background }) => {
		renderForm({ activeMethod: 'app', ...(surface === undefined ? {} : { surface }) });
		const classes = document.getElementById('step-up')?.className.split(/\s+/u) ?? [];
		expect(classes).toEqual(
			expect.arrayContaining([
				'max-w-md',
				'rounded-xl',
				'border',
				'border-border-strong',
				background,
			]),
		);
		const cancel = document.getElementById('step-up-cancel');
		const footer = cancel?.parentElement;
		expect(footer?.className.split(/\s+/u)).not.toContain('flex-wrap');
		expect(
			[...(footer?.querySelectorAll('[data-sb-step-up-switch]') ?? [])].map(
				(button) => button.textContent,
			),
		).toEqual(['Recovery code', 'Passkey']);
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
