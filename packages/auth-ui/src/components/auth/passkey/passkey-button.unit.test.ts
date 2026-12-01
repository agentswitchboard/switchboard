// @vitest-environment jsdom
import { AuthProvider } from '@auth-ui/components/auth/auth-provider';
import { PasskeyButton } from '@auth-ui/components/auth/passkey/passkey-button';
import type { AuthClient } from '@better-auth-ui/core';
import { passkeyPlugin } from '@better-auth-ui/core/plugins/passkey';
import { QueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

function createPasskeyClient(): {
	readonly authClient: AuthClient;
	readonly signInPasskey: ReturnType<typeof vi.fn>;
} {
	const signInPasskey = vi.fn(async () => ({ data: { user: { id: 'user-1' } }, error: null }));
	const client = {
		signIn: { passkey: signInPasskey },
		getSession: vi.fn(async () => ({ data: null, error: null })),
		$store: { listen: () => () => undefined, notify: () => undefined, atoms: {} },
	};
	return { authClient: client as unknown as AuthClient, signInPasskey };
}

function renderPasskeyButton(props: {
	readonly authClient: AuthClient;
	readonly pluginAutoFill: boolean;
	readonly buttonAutoFill?: boolean;
}): ReactElement {
	return createElement(
		AuthProvider,
		{
			authClient: props.authClient,
			queryClient: new QueryClient({ defaultOptions: { mutations: { retry: false } } }),
			navigate: () => undefined,
			Link: (linkProps: { href: string; children?: React.ReactNode }) =>
				createElement('a', { href: linkProps.href }, linkProps.children),
			plugins: [passkeyPlugin({ autoFill: props.pluginAutoFill })],
		},
		createElement(
			PasskeyButton,
			props.buttonAutoFill === undefined ? {} : { autoFill: props.buttonAutoFill },
		),
	);
}

beforeEach(() => {
	vi.stubGlobal('PublicKeyCredential', {
		isConditionalMediationAvailable: vi.fn(async () => true),
	});
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it('does not trigger passkey autofill on mount when passkeyPlugin({ autoFill: false }) is configured', async () => {
	const { authClient, signInPasskey } = createPasskeyClient();

	render(renderPasskeyButton({ authClient, pluginAutoFill: false }));
	await Promise.resolve();
	await Promise.resolve();

	expect(signInPasskey).not.toHaveBeenCalled();

	// Clicking the button still triggers explicit non-autofill passkey sign-in.
	fireEvent.click(screen.getByRole('button', { name: /Continue with Passkey/iu }));
	await waitFor(() => expect(signInPasskey).toHaveBeenCalledTimes(1));
	expect(signInPasskey).toHaveBeenCalledWith(expect.objectContaining({ autoFill: false }));
});

it('respects an explicit autoFill={false} prop override even when plugin autoFill is true', async () => {
	const { authClient, signInPasskey } = createPasskeyClient();

	render(renderPasskeyButton({ authClient, pluginAutoFill: true, buttonAutoFill: false }));
	await Promise.resolve();
	await Promise.resolve();

	expect(signInPasskey).not.toHaveBeenCalled();
});

it('runs conditional UI autofill on mount only when autoFill is enabled', async () => {
	const { authClient, signInPasskey } = createPasskeyClient();

	render(renderPasskeyButton({ authClient, pluginAutoFill: true }));

	await waitFor(() => expect(signInPasskey).toHaveBeenCalledTimes(1));
	expect(signInPasskey).toHaveBeenCalledWith(expect.objectContaining({ autoFill: true }));
});
