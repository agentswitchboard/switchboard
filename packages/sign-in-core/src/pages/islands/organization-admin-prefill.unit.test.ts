// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	buildCleanedCreateWorkspaceUrl,
	OrganizationAdmin,
	readCreateWorkspaceDraftFromSearch,
} from '#sign-in-core/pages/islands/organization-admin';
import type { OrganizationAdminPorts } from '#sign-in-core/pages/islands/organization-admin-calls';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const TEST_ORG_ID = organizationIdSchema.parse('019f0000-0000-7000-8000-000000000001');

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

describe('/organization-admin query prefill', () => {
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
});
