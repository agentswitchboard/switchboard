// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import { LiveRequestBar } from '#sign-in-core/pages/islands/live-request-bar';
import {
	buildCleanedCreateWorkspaceUrl,
	OrganizationAdmin,
	readCreateWorkspaceDraftFromSearch,
} from '#sign-in-core/pages/islands/organization-admin';
import type { OrganizationAdminPorts } from '#sign-in-core/pages/islands/organization-admin-calls';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const TEST_ORG_ID = organizationIdSchema.parse('019f0000-0000-7000-8000-000000000001');

const TEST_NAVIGATION: SignedInNavigationState = {
	page: '/approvals',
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

function stubAdminPorts(): OrganizationAdminPorts {
	return {
		openPersonLink: async () => {
			throw new Error('offline test stub');
		},
		nextId: () => '019f0000-0000-7000-8000-000000000099',
		verifySecondFactor: async () => false,
		reload: vi.fn(),
	};
}

function setControlValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
	const prototype =
		element instanceof HTMLTextAreaElement
			? HTMLTextAreaElement.prototype
			: HTMLInputElement.prototype;
	const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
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
	window.history.replaceState(null, '', '/');
	vi.unstubAllGlobals();
});

describe('workspace draft commit & /organization-admin query prefill', () => {
	it('parses createWorkspace + createWorkspaceDescription and builds cleaned URLs cleanly', () => {
		expect(
			readCreateWorkspaceDraftFromSearch(
				'?createWorkspace=staging-east&createWorkspaceDescription=Staging%20cluster%20policies',
			),
		).toEqual({
			name: 'staging-east',
			description: 'Staging cluster policies',
		});
		expect(readCreateWorkspaceDraftFromSearch('?keep=1')).toBeNull();
		expect(
			buildCleanedCreateWorkspaceUrl({
				pathname: '/organization-admin',
				search: '?keep=1&createWorkspace=staging-east&createWorkspaceDescription=Notes',
				hash: '#workspaces',
			}),
		).toBe('/organization-admin?keep=1#workspaces');
	});

	it('opens the Create Workspace sheet prefilled with both name and description from query params and cleans the URL', async () => {
		window.history.replaceState(
			null,
			'',
			'/organization-admin?keep=1&createWorkspace=staging-east&createWorkspaceDescription=Staging%20cluster%20policies',
		);

		await act(async () => {
			activeRoot?.render(
				createElement(OrganizationAdmin, {
					organizationId: TEST_ORG_ID,
					organizationName: 'Sunstack',
					operationId: '019f0000-0000-7000-8000-000000000010',
					showPeopleLink: true,
					ports: stubAdminPorts(),
				}),
			);
			await Promise.resolve();
		});

		await vi.waitFor(() => {
			expect(document.querySelector('#workspace-name')).not.toBeNull();
			expect(document.querySelector('#workspace-description')).not.toBeNull();
		});

		const nameInput = document.querySelector('#workspace-name');
		const descriptionInput = document.querySelector('#workspace-description');
		expect(nameInput instanceof HTMLInputElement ? nameInput.value : '').toBe('staging-east');
		expect(descriptionInput instanceof HTMLTextAreaElement ? descriptionInput.value : '').toBe(
			'Staging cluster policies',
		);
		expect(window.location.pathname).toBe('/organization-admin');
		expect(window.location.search).toBe('?keep=1');
	});

	it('preserves both workspace name and description when LiveRequestBar navigates to /organization-admin or invokes onCommitCreateWorkspace', async () => {
		const navigated: string[] = [];
		await act(async () => {
			activeRoot?.render(
				createElement(LiveRequestBar, {
					navigation: TEST_NAVIGATION,
					onNavigate: (href) => {
						navigated.push(href);
					},
				}),
			);
			await Promise.resolve();
		});

		const promptInput = document.querySelector('input[aria-label="Request Bar"]');
		expect(promptInput instanceof HTMLInputElement).toBe(true);
		if (promptInput instanceof HTMLInputElement) {
			await act(async () => {
				setControlValue(promptInput, 'create workspace alpha-prod');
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

		const descInput = document.querySelector('textarea[id^="proposal-desc-"]');
		expect(descInput instanceof HTMLTextAreaElement).toBe(true);
		if (descInput instanceof HTMLTextAreaElement) {
			await act(async () => {
				setControlValue(descInput, 'Production cluster policies');
				await Promise.resolve();
			});
		}

		const submitButton = [...document.querySelectorAll('button')].find(
			(button) =>
				button.textContent?.includes('Create workspace') &&
				button.previousElementSibling?.textContent?.trim() === 'Discard',
		);
		expect(submitButton).toBeDefined();
		await act(async () => {
			submitButton?.click();
			await Promise.resolve();
		});

		expect(navigated).toHaveLength(1);
		const targetUrl = new URL(navigated[0] ?? '', 'https://auth.example.invalid');
		expect(targetUrl.pathname).toBe('/organization-admin');
		expect(targetUrl.searchParams.get('createWorkspace')).toBe('alpha-prod');
		expect(targetUrl.searchParams.get('createWorkspaceDescription')).toBe(
			'Production cluster policies',
		);

		const committed: { readonly name: string; readonly description: string }[] = [];
		await act(async () => {
			activeRoot?.render(
				createElement(LiveRequestBar, {
					navigation: { ...TEST_NAVIGATION, page: '/organization-admin' },
					onCommitCreateWorkspace: (input) => {
						committed.push(input);
					},
				}),
			);
			await Promise.resolve();
		});

		const promptInput2 = document.querySelector('input[aria-label="Request Bar"]');
		expect(promptInput2 instanceof HTMLInputElement).toBe(true);
		if (promptInput2 instanceof HTMLInputElement) {
			await act(async () => {
				setControlValue(promptInput2, 'create workspace beta-dev');
				await Promise.resolve();
			});
			const askButton2 = [...document.querySelectorAll('button')].find(
				(button) => button.textContent?.trim() === 'Ask',
			);
			expect(askButton2).toBeDefined();
			await act(async () => {
				askButton2?.click();
				await Promise.resolve();
			});
		}
		const descInput2 = document.querySelector('textarea[id^="proposal-desc-"]');
		expect(descInput2 instanceof HTMLTextAreaElement).toBe(true);
		if (descInput2 instanceof HTMLTextAreaElement) {
			await act(async () => {
				setControlValue(descInput2, 'Dev sandbox');
				await Promise.resolve();
			});
		}
		const submitButton2 = [...document.querySelectorAll('button')].find(
			(button) =>
				button.textContent?.includes('Create workspace') &&
				button.previousElementSibling?.textContent?.trim() === 'Discard',
		);
		expect(submitButton2).toBeDefined();
		await act(async () => {
			submitButton2?.click();
			await Promise.resolve();
		});

		expect(committed).toEqual([{ name: 'beta-dev', description: 'Dev sandbox' }]);
	});
});
