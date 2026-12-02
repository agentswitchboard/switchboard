// @vitest-environment jsdom
import type { PasskeyListItem } from '@agent-collaboration/switchboard-auth-ui';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import type { LinkedAccountsPorts } from '#sign-in-core/pages/islands/linked-accounts';
import type { PasskeyManagementPorts } from '#sign-in-core/pages/islands/live-security-view';
import { SignedInNavigation } from '#sign-in-core/pages/islands/signed-in-navigation';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const TEST_ORG_ID = organizationIdSchema.parse('019f0000-0000-7000-8000-000000000001');

const ME_NAVIGATION: SignedInNavigationState = {
	page: '/me',
	destinations: ['/approvals', '/me', '/people'],
	activeOrganization: {
		organizationId: TEST_ORG_ID,
		organizationName: 'Sunstack',
		role: 'owner',
	},
	choices: [
		{
			organizationId: TEST_ORG_ID,
			organizationName: 'Sunstack',
			role: 'owner',
		},
	],
	showOrganizationAdmin: true,
	accountEmail: 'owner@example.invalid',
};

function setInputValue(element: HTMLInputElement, value: string): void {
	const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
	descriptor?.set?.call(element, value);
	element.dispatchEvent(new Event('input', { bubbles: true }));
	element.dispatchEvent(new Event('change', { bubbles: true }));
}

let activeRoot: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
	Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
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
	container = document.createElement('div');
	document.body.append(container);
	activeRoot = createRoot(container);
});

afterEach(() => {
	if (activeRoot !== null) {
		act(() => {
			activeRoot?.unmount();
		});
		activeRoot = null;
	}
	container?.remove();
	container = null;
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

describe('SignedInNavigation /me passkey refresh after Request Bar removal (F6)', () => {
	it('refreshes LiveSecurityView and drops the removed key from Request Bar even when the first post-remove list() rejects once', async () => {
		const firstKey: PasskeyListItem = {
			id: 'pk-1',
			name: 'YubiKey 5C Primary',
			created: 'Added 2030-01-01',
			lastUsed: 'Passkey credential',
		};
		const secondKey: PasskeyListItem = {
			id: 'pk-2',
			name: 'MacBook Touch ID',
			created: 'Added 2030-01-01',
			lastUsed: 'Passkey credential',
		};
		const initialKeys: readonly PasskeyListItem[] = [firstKey, secondKey];
		const remainingKeys: readonly PasskeyListItem[] = [secondKey];

		let listCallCount = 0;
		const list = vi.fn(async (): Promise<readonly PasskeyListItem[]> => {
			listCallCount += 1;
			if (listCallCount === 1) {
				return initialKeys;
			}
			if (listCallCount === 2) {
				throw new Error('transient list failure right after remove');
			}
			return remainingKeys;
		});
		const remove = vi.fn(async (_passkeyId: string) => true as const);

		const passkeyPorts: PasskeyManagementPorts = {
			list,
			add: async () => false,
			rename: async () => false,
			remove,
		};
		const linkedAccountsPorts: LinkedAccountsPorts = {
			fetch: async () =>
				new Response(JSON.stringify([]), {
					status: 200,
					headers: { 'content-type': 'application/json' },
				}),
			assign: vi.fn(),
		};

		await act(async () => {
			activeRoot?.render(
				createElement(SignedInNavigation, {
					navigation: ME_NAVIGATION,
					passkeyPorts,
					people: null,
					linkedAccountsPorts,
				}),
			);
			await Promise.resolve();
		});

		await vi.waitFor(() => {
			expect(document.body.textContent).toContain('YubiKey 5C Primary');
			expect(document.body.textContent).toContain('MacBook Touch ID');
		});

		// Trigger Tier-0 Request Bar remove passkey proposal for pk-1.
		const promptInput = document.querySelector('input[aria-label="Request Bar"]');
		expect(promptInput instanceof HTMLInputElement).toBe(true);
		if (promptInput instanceof HTMLInputElement) {
			await act(async () => {
				setInputValue(promptInput, 'remove passkey pk-1');
				await Promise.resolve();
			});
			const askButton = [...document.querySelectorAll('button')].find(
				(button) => button.textContent?.trim() === 'Ask',
			);
			expect(askButton).toBeDefined();
			await act(async () => {
				askButton?.click();
				await Promise.resolve();
			});
		}

		// Click proposal confirm button to open AlertDialog.
		const reviewButton = [...document.querySelectorAll('button')].find(
			(button) =>
				button.textContent?.trim() === 'Remove passkey' &&
				button.previousElementSibling?.textContent?.trim() === 'Discard',
		);
		expect(reviewButton).toBeDefined();
		await act(async () => {
			reviewButton?.click();
			await Promise.resolve();
		});

		const dialog = document.querySelector('[role="alertdialog"]');
		expect(dialog).not.toBeNull();
		const dialogConfirm = [...(dialog?.querySelectorAll('button') ?? [])].find(
			(button) => button.textContent?.trim() === 'Remove passkey',
		);
		expect(dialogConfirm).toBeDefined();

		await act(async () => {
			dialogConfirm?.click();
			await Promise.resolve();
			await Promise.resolve();
		});

		expect(remove).toHaveBeenCalledWith('pk-1');

		// LiveSecurityView unconditionally refreshed via refreshVersion despite call #2 rejecting.
		await vi.waitFor(() => {
			expect(list.mock.calls.length).toBeGreaterThanOrEqual(3);
			expect(document.body.textContent).not.toContain('YubiKey 5C Primary');
			expect(document.body.textContent).toContain('MacBook Touch ID');
		});
	});
});
