// @vitest-environment jsdom
import { Toaster } from '@agent-collaboration/tool-access-ui/ui/sonner';
import { AuthProvider } from '@auth-ui/components/auth/auth-provider';
import { ConfirmSecondFactorStep } from '@auth-ui/components/auth/two-factor/confirm-second-factor-step';
import { twoFactorPlugin } from '@auth-ui/lib/auth/two-factor-plugin';
import type { AuthClient } from '@better-auth-ui/core';
import { QueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const labels = {
	appCodeDescription: 'Enter the code from your app.',
	confirm: 'Confirm',
	recoveryCode: 'Recovery code',
	recoveryCodeDescription: 'Enter a recovery code.',
	useRecoveryCode: 'Use a recovery code instead',
	useAppCode: 'Use your authenticator app instead',
};

/** What Better Auth's client throws with `throw: true`: the HTTP status and
 * Better Auth's error body (`code`, `message`). */
function betterAuthRefusal(status: number, code: string, message: string): Error {
	return Object.assign(new Error(message), {
		status,
		statusText: message,
		error: { code, message },
	});
}

/** The injected auth client is the component's boundary; only the two-factor
 * calls it makes are answered, each with the refusal under test. */
function refusingClient(refusal: Error): AuthClient {
	const refuse = async (): Promise<never> => {
		throw refusal;
	};
	const client = {
		twoFactor: { verifyTotp: vi.fn(refuse), verifyBackupCode: vi.fn(refuse) },
		getSession: vi.fn(async () => ({ data: null, error: null })),
		$store: { listen: () => () => undefined, notify: () => undefined, atoms: {} },
	};
	return client as unknown as AuthClient;
}

function renderStep(
	authClient: AuthClient,
	passkey?: { readonly onConfirmed: () => void; readonly onConfirmPasskey: () => Promise<boolean> },
): ReactElement {
	return createElement(
		AuthProvider,
		{
			authClient,
			queryClient: new QueryClient({ defaultOptions: { mutations: { retry: false } } }),
			navigate: () => undefined,
			Link: (props: { href: string; children?: React.ReactNode }) =>
				createElement('a', { href: props.href }, props.children),
			plugins: [twoFactorPlugin({ allowPasswordless: true })],
		},
		createElement(ConfirmSecondFactorStep, {
			onConfirmed: passkey?.onConfirmed ?? ((): void => undefined),
			labels,
			...(passkey === undefined ? {} : { onConfirmPasskey: passkey.onConfirmPasskey }),
		}),
		createElement(Toaster),
	);
}

beforeEach(() => {
	vi.stubGlobal('matchMedia', (query: string): MediaQueryList => ({
		matches: false,
		media: query,
		onchange: null,
		addListener: (): void => {},
		removeListener: (): void => {},
		addEventListener: (): void => {},
		removeEventListener: (): void => {},
		dispatchEvent: (): boolean => true,
	}));
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe(): void {}
			unobserve(): void {}
			disconnect(): void {}
		},
	);
	// input-otp probes the caret position after focus; jsdom has no layout to answer with.
	document.elementFromPoint = (): Element | null => null;
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** Better Auth UI's default (owner decision C2 = B, 13 Nov): a refusal shows
 * inline in the form and in one toast, both in Better Auth's own words. */
async function refusedRecoveryCode(refusal: Error): Promise<void> {
	render(renderStep(refusingClient(refusal)));
	fireEvent.click(screen.getByRole('button', { name: labels.useRecoveryCode }));
	fireEvent.change(screen.getByLabelText(labels.recoveryCode), { target: { value: 'used-code' } });
	fireEvent.click(screen.getByRole('button', { name: labels.confirm }));
}

const toasts = (): string[] =>
	[...document.querySelectorAll('[data-sonner-toast]')].map((toast) => toast.textContent ?? '');

it("shows a refused recovery code inline and in one toast, in Better Auth's words", async () => {
	await refusedRecoveryCode(betterAuthRefusal(401, 'INVALID_BACKUP_CODE', 'Invalid backup code'));

	await waitFor(() => expect(toasts()).toHaveLength(1));
	expect(toasts()[0]).toContain('Invalid backup code');
	const inline = [...document.querySelectorAll('form [data-slot="field-error"]')].map(
		(node) => node.textContent,
	);
	expect(inline).toEqual(['Invalid backup code']);
});

it('shows any other refusal the same way, in its own words', async () => {
	await refusedRecoveryCode(
		betterAuthRefusal(429, 'TOO_MANY_REQUESTS', 'Too many requests. Try again later.'),
	);

	await waitFor(() => expect(toasts()).toHaveLength(1));
	expect(toasts()[0]).toContain('Too many requests. Try again later.');
	expect(
		[...document.querySelectorAll('form [data-slot="field-error"]')].map(
			(node) => node.textContent,
		),
	).toEqual(['Too many requests. Try again later.']);
});

/** While pending, the spinner's own label joins the button's accessible name. */
const passkeyName = { name: /Confirm with passkey$/ } as const;
const passkeyFailure = "Passkey confirmation didn't complete. Try again, or use a code instead.";
const unusedClient = (): AuthClient => refusingClient(betterAuthRefusal(401, 'UNUSED', 'unused'));

it('offers no passkey button when the page gives no passkey confirmation', () => {
	// Arrange / Act
	render(renderStep(unusedClient()));

	// Assert
	expect(screen.queryByRole('button', passkeyName)).toBeNull();
});

it('confirms with a passkey once the page reports it accepted', async () => {
	// Arrange
	const onConfirmed = vi.fn();
	render(renderStep(unusedClient(), { onConfirmed, onConfirmPasskey: async () => true }));

	// Act
	fireEvent.click(screen.getByRole('button', passkeyName));

	// Assert
	await waitFor(() => expect(onConfirmed).toHaveBeenCalledTimes(1));
	expect(document.querySelector('[role="alert"]')).toBeNull();
});

it.each([
	{ ending: 'reports not confirmed', confirm: async (): Promise<boolean> => false },
	{
		ending: 'rejects',
		confirm: async (): Promise<boolean> => {
			throw new Error('authenticator gone');
		},
	},
])('shows an inline error and does not confirm when the passkey $ending', async ({ confirm }) => {
	// Arrange
	const onConfirmed = vi.fn();
	render(renderStep(unusedClient(), { onConfirmed, onConfirmPasskey: confirm }));

	// Act
	fireEvent.click(screen.getByRole('button', passkeyName));

	// Assert
	await waitFor(() =>
		expect(document.querySelector('[role="alert"]')?.textContent).toBe(passkeyFailure),
	);
	expect(onConfirmed).not.toHaveBeenCalled();
	expect(screen.getByRole('button', passkeyName)).toHaveProperty('disabled', false);
});

it('disables the passkey button and the code controls while the passkey confirms', async () => {
	// Arrange
	const pending = Promise.withResolvers<boolean>();
	const onConfirmed = vi.fn();
	render(renderStep(unusedClient(), { onConfirmed, onConfirmPasskey: () => pending.promise }));

	// Act
	fireEvent.click(screen.getByRole('button', passkeyName));

	// Assert
	await waitFor(() =>
		expect(screen.getByRole('button', passkeyName)).toHaveProperty('disabled', true),
	);
	expect(screen.getByRole('button', { name: labels.useRecoveryCode })).toHaveProperty(
		'disabled',
		true,
	);
	expect(screen.getByRole('button', { name: /Confirm$/ })).toHaveProperty('disabled', true);
	pending.resolve(true);
	await waitFor(() => expect(onConfirmed).toHaveBeenCalledTimes(1));
});
