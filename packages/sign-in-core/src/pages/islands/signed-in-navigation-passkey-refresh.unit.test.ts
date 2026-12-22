// @vitest-environment jsdom

import type { PasskeyListItem } from '@agent-collaboration/switchboard-auth-ui';
import {
	ComposerTaskRequestSchema,
	type ComposerTaskRequest,
	type SwitchboardTaskStreamFrame,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import type { LinkedAccountsPorts } from '#sign-in-core/pages/islands/linked-accounts';
import type { PasskeyManagementPorts } from '#sign-in-core/pages/islands/live-security-view';
import { SignedInNavigation } from '#sign-in-core/pages/islands/signed-in-navigation';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

import { armDestructiveButton } from './workspace-members-test-harness';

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
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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

function composeResponse(proposeRemoval: boolean): Response {
	const frames: SwitchboardTaskStreamFrame[] = proposeRemoval
		? [
				{ type: 'root', mode: 'propose', drawerSize: null },
				{
					type: 'propose-card',
					cardKind: 'removePasskey',
					targetRef: 'pk-1',
					preparedActionId: 'remove',
				},
				{ type: 'fill', fieldId: 'passkeyId', value: 'pk-1' },
				{ type: 'done' },
			]
		: [
				{ type: 'root', mode: 'show', drawerSize: null },
				{ type: 'reply', textDelta: 'Current passkeys' },
				{ type: 'done' },
			];
	return new Response(frames.map((frame) => JSON.stringify(frame)).join('\n') + '\n', {
		headers: { 'content-type': 'application/x-ndjson' },
	});
}

async function askAgent(prompt: string): Promise<void> {
	await act(async () => {
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
	});
	const input = await vi.waitFor(() => {
		const element = document.querySelector(
			'[data-agent-openness="open"] input[aria-label="Ask Switchboard"]',
		);
		if (!(element instanceof HTMLInputElement)) throw new Error('Waiting for the agent input');
		return element;
	});
	await act(async () => {
		setInputValue(input, prompt);
	});
	await act(async () => {
		input.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
		);
	});
}

async function clickButton(scope: string, label: string): Promise<void> {
	const button = await vi.waitFor(() => {
		const match = Array.from(document.querySelectorAll<HTMLButtonElement>(`${scope} button`)).find(
			(candidate) => candidate.textContent?.trim() === label && !candidate.disabled,
		);
		if (!match) throw new Error(`Waiting for ${label} in ${scope}`);
		return match;
	});
	await act(async () => {
		button.click();
	});
}

const passkeyList = '[role="region"][aria-label="Passkey list"]';
const primary: PasskeyListItem = {
	id: 'pk-1',
	name: 'YubiKey 5C Primary',
	created: 'Added 2030-01-01',
	lastUsed: '',
};
const secondary: PasskeyListItem = {
	id: 'pk-2',
	name: 'MacBook Touch ID',
	created: 'Added 2030-01-01',
	lastUsed: '',
};
const primaryItem = { itemKind: 'passkey', itemId: primary.id, title: primary.name };
const secondaryItem = { itemKind: 'passkey', itemId: secondary.id, title: secondary.name };

describe('SignedInNavigation /me passkey refresh after agent removal (F6)', () => {
	it.each([
		{ refresh: 'succeeds', failsOnce: false },
		{ refresh: 'fails once and is retried', failsOnce: true },
	])(
		'refreshes Security and publishes only the remaining passkey when list() $refresh',
		async ({ failsOnce }) => {
			const requests: ComposerTaskRequest[] = [];
			const compose = vi.fn<typeof fetch>(async (url, init) => {
				if (url !== '/api/ui/compose' || init?.method !== 'POST' || typeof init.body !== 'string')
					throw new Error('Expected a compose POST');
				requests.push(ComposerTaskRequestSchema.parse(JSON.parse(init.body)));
				return composeResponse(requests.length === 1);
			});
			vi.stubGlobal('fetch', compose);
			const list = vi
				.fn<PasskeyManagementPorts['list']>()
				.mockResolvedValueOnce([primary, secondary])
				.mockResolvedValue([secondary]);
			if (failsOnce) list.mockRejectedValueOnce(new Error('Transient refresh failure'));
			const remove = vi.fn<PasskeyManagementPorts['remove']>().mockResolvedValue(true);
			const passkeyPorts: PasskeyManagementPorts = {
				list,
				remove,
				add: async () => false,
				rename: async () => false,
			};
			const linkedAccountsPorts: LinkedAccountsPorts = {
				fetch: async () => Response.json([]),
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
			});
			await vi.waitFor(() => {
				const text = document.querySelector(passkeyList)?.textContent;
				expect(text).toContain(primary.name);
				expect(text).toContain(secondary.name);
			});

			await askAgent('Remove passkey pk-1');
			const card = '[data-sb-card-kind="removePasskey"]';
			const draft = await vi.waitFor(() => {
				const target = document.querySelector(card);
				if (!target) throw new Error('Missing removal draft');
				return target;
			});
			await armDestructiveButton('Remove passkey', draft);
			expect(document.querySelector('[role="alertdialog"]')).toBeNull();
			await clickButton(card, 'Confirm remove passkey');
			expect(requests[0]?.location.visibleItems).toEqual([primaryItem, secondaryItem]);
			const dialog = '[role="alertdialog"]';
			await vi.waitFor(() => {
				const text = document.querySelector(dialog)?.textContent;
				expect(text).toContain(primary.name);
				expect(text).toContain(primary.id);
				expect(text).not.toContain(secondary.name);
			});
			expect(remove).not.toHaveBeenCalled();
			expect(list).toHaveBeenCalledTimes(1);
			await clickButton(dialog, 'Remove passkey');
			await vi.waitFor(() => {
				expect(remove).toHaveBeenCalledExactlyOnceWith(primary.id);
				expect(list).toHaveBeenCalledTimes(2);
				expect(document.querySelector('[data-agent-openness="folded"]')).not.toBeNull();
			});
			expect(list.mock.invocationCallOrder[1]).toBeGreaterThan(
				remove.mock.invocationCallOrder[0] ?? 0,
			);

			if (failsOnce) {
				await vi.waitFor(() =>
					expect(document.querySelector(passkeyList)?.textContent).toContain(
						'Passkeys are unavailable. Refresh to try again.',
					),
				);
			}
			// Ask before retrying: a later successful listing must not mask stale agent context.
			await askAgent('Which passkeys remain?');
			await vi.waitFor(() => expect(requests).toHaveLength(2));
			expect(requests[1]?.location).toMatchObject({
				page: 'security',
				selection: null,
				visibleItems: [secondaryItem],
			});
			expect(requests[1]?.task).toEqual({ turns: [], draft: null });
			expect(list).toHaveBeenCalledTimes(2);
			if (failsOnce) {
				await clickButton(passkeyList, 'Retry');
				await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(3));
			}
			await vi.waitFor(() => {
				const text = document.querySelector(passkeyList)?.textContent;
				expect(text).not.toContain(primary.name);
				expect(text).toContain(secondary.name);
			});
		},
	);
});
