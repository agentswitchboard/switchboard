// Disable Zod's JIT before constructing any browser schema.
import '#sign-in-core/pages/islands/zod-without-jit';
import type { PasskeyListItem } from '@agent-collaboration/switchboard-auth-ui';
import { useRouter, useRouterState } from '@tanstack/react-router';
import { useCallback, type ReactElement } from 'react';
import { z } from 'zod';

import { browserAuthClient } from '#sign-in-core/pages/islands/browser-auth-client';
import { verifySecondFactor } from '#sign-in-core/pages/islands/browser-second-factor';
import type { LinkedAccountsPorts } from '#sign-in-core/pages/islands/linked-accounts';
import type {
	PasskeyManagementPorts,
	PasskeyMutationResult,
} from '#sign-in-core/pages/islands/live-security-view';
import { signedInPersonLink } from '#sign-in-core/pages/islands/live-switchboard-shell';
import { confirmBrowserPasskey } from '#sign-in-core/pages/islands/passkey-step-up';
import type { SignInIslandState } from '#sign-in-core/pages/islands/sign-in-island-state';
import { SignedInSecurity, type SecurityTab } from '#sign-in-core/pages/islands/signed-in-security';

const linkedAccountsPorts: LinkedAccountsPorts = {
	fetch: (input, init) => fetch(input, init),
	assign: (url): void => location.assign(url),
	verifySecondFactor,
	confirmPasskey: confirmBrowserPasskey,
};

const listedPasskeysSchema = z.array(
	z.object({
		id: z.string(),
		name: z.string().nullable().optional(),
		createdAt: z.union([z.string(), z.date()]).nullable().optional(),
	}),
);

const passkeyDateFormatter = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' });

function formatPasskeyDate(value: string | Date | null | undefined): string {
	if (value === null || value === undefined) return '';
	const date = value instanceof Date ? value : new Date(value);
	if (Number.isNaN(date.getTime())) return '';
	return `Added ${passkeyDateFormatter.format(date)}`;
}

function passkeyResultFromError(error: { readonly status?: number } | null): PasskeyMutationResult {
	if (error === null) return true;
	return error.status === 403 ? 'step-up-required' : false;
}

export function defaultPasskeyName(userAgent: string): string {
	if (/iPhone/i.test(userAgent)) return 'iPhone Passkey';
	if (/iPad/i.test(userAgent)) return 'iPad Passkey';
	if (/Android/i.test(userAgent)) return 'Android Passkey';
	if (/Macintosh|Mac OS/i.test(userAgent)) return 'Mac Passkey';
	if (/Windows/i.test(userAgent)) return 'Windows Passkey';
	if (/Linux/i.test(userAgent)) return 'Linux Passkey';
	return 'Device Passkey';
}

const passkeyManagementPorts: PasskeyManagementPorts = {
	list: async (): Promise<readonly PasskeyListItem[]> => {
		const response = await fetch('/api/auth/passkey/list-user-passkeys', {
			method: 'GET',
			credentials: 'same-origin',
		});
		if (!response.ok)
			throw new Error('Switchboard could not load your passkeys. Refresh to try again.');
		const parsed = listedPasskeysSchema.parse(await response.json());
		return parsed.map((entry) => ({
			id: entry.id,
			name:
				entry.name !== null && entry.name !== undefined && entry.name.trim().length > 0
					? entry.name
					: 'Passkey',
			created: formatPasskeyDate(entry.createdAt),
			lastUsed: '',
		}));
	},
	add: async (): Promise<PasskeyMutationResult> => {
		const name = defaultPasskeyName(typeof navigator === 'undefined' ? '' : navigator.userAgent);
		const result = await browserAuthClient.passkey.addPasskey({ name });
		return passkeyResultFromError(result.error);
	},
	rename: async (passkeyId: string, name: string): Promise<PasskeyMutationResult> => {
		const result = await browserAuthClient.$fetch('/passkey/update-passkey', {
			method: 'POST',
			body: { id: passkeyId, name },
		});
		return passkeyResultFromError(result.error);
	},
	remove: async (passkeyId: string): Promise<PasskeyMutationResult> => {
		const result = await browserAuthClient.$fetch('/passkey/remove', {
			method: 'POST',
			body: { id: passkeyId },
		});
		return passkeyResultFromError(result.error);
	},
};

export function renderMeIsland(state: SignInIslandState): ReactElement | null {
	if (state.kind !== 'signed-in-app') return null;
	return state.navigation.page === '/me' ? <MeRoute state={state} /> : null;
}

function MeRoute({
	state,
}: {
	readonly state: Extract<SignInIslandState, { kind: 'signed-in-app' }>;
}): ReactElement {
	const router = useRouter();
	const tab = useRouterState({
		select: (current) => new URLSearchParams(current.location.searchStr).get('tab'),
	});
	const selectTab = useCallback(
		(next: SecurityTab): void => {
			void router.navigate({
				to: '/me',
				search: next === 'signing-keys' ? { tab: next } : {},
				replace: true,
			});
		},
		[router],
	);
	return (
		<SignedInSecurity
			tab={tab}
			onSelectTab={selectTab}
			navigation={state.navigation}
			passkeyPorts={passkeyManagementPorts}
			linkedAccountsPorts={linkedAccountsPorts}
			personLink={signedInPersonLink}
		/>
	);
}
