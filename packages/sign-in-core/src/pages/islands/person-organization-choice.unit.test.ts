// @vitest-environment jsdom
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import {
	organizationSwitchRefusedWords,
	PersonOrganizationChoice,
	rememberOrganizationSwitchRefusal,
	switchPersonOrganization,
	takeOrganizationSwitchRefusal,
} from '#sign-in-core/pages/islands/person-organization-choice';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

it('enables membership choices when the mounted island owns submission', async (): Promise<void> => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	try {
		await React.act(async (): Promise<void> => {
			root.render(
				React.createElement(PersonOrganizationChoice, {
					activeOrganizationId: null,
					choices: [
						{
							organizationId: organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1'),
							organizationName: 'First organization',
							role: 'owner',
						},
						{
							organizationId: organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a2'),
							organizationName: 'Second organization',
							role: 'member',
						},
					],
				}),
			);
		});
		expect(container.querySelectorAll('#choose-organization button')).toHaveLength(2);
		expect(container.querySelectorAll('#choose-organization button:not([disabled])')).toHaveLength(
			2,
		);
	} finally {
		await React.act(async (): Promise<void> => root.unmount());
		container.remove();
		vi.unstubAllGlobals();
	}
});

it.each(['success', 'refused', 'lost-reply'] as const)(
	're-renders the server page after %s without replaying the switch',
	async (ending) => {
		const actions: string[] = [];
		await switchPersonOrganization('019a3dce-2000-7000-8000-0000000000a1', {
			setActive: async (organizationId: string): Promise<{ readonly ok: boolean }> => {
				actions.push(`switch:${organizationId}`);
				if (ending === 'lost-reply')
					throw new Error('Response lost after the server may have committed');
				return { ok: ending === 'success' };
			},
			replace: (): void => {
				actions.push('replace');
			},
			showRefusal: (): void => {
				actions.push('refusal');
			},
		});
		expect(actions).toEqual([
			`switch:019a3dce-2000-7000-8000-0000000000a1`,
			...(ending === 'refused' ? ['refusal'] : []),
			'replace',
		]);
	},
);

/** One tab's session storage, as the browser keeps it across a reload. */
function tabStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
	const entries = new Map<string, string>();
	return {
		getItem: (key: string): string | null => entries.get(key) ?? null,
		setItem: (key: string, value: string): void => {
			entries.set(key, value);
		},
		removeItem: (key: string): void => {
			entries.delete(key);
		},
	};
}

it('remembers a refused switch across the reload and tells the next page exactly once', async () => {
	// Arrange
	const storage = tabStorage();

	// Act
	await switchPersonOrganization('019a3dce-2000-7000-8000-0000000000a1', {
		setActive: async (): Promise<{ readonly ok: boolean }> => ({ ok: false }),
		replace: (): void => {},
		showRefusal: (): void => rememberOrganizationSwitchRefusal(storage),
	});
	const afterReload = takeOrganizationSwitchRefusal(storage);
	const afterNextReload = takeOrganizationSwitchRefusal(storage);

	// Assert
	expect([afterReload, afterNextReload]).toEqual([true, false]);
});

function refuse(): never {
	throw new DOMException('blocked', 'SecurityError');
}

it('still reloads after a refusal when the browser restricts storage', async () => {
	// Arrange
	const blocked: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
		getItem: refuse,
		setItem: refuse,
		removeItem: refuse,
	};
	let replaced = 0;

	// Act
	await switchPersonOrganization('019a3dce-2000-7000-8000-0000000000a1', {
		setActive: async (): Promise<{ readonly ok: boolean }> => ({ ok: false }),
		replace: (): void => {
			replaced += 1;
		},
		showRefusal: (): void => rememberOrganizationSwitchRefusal(blocked),
	});

	// Assert
	expect(replaced).toBe(1);
	expect(takeOrganizationSwitchRefusal(blocked)).toBe(false);
	expect(takeOrganizationSwitchRefusal(null)).toBe(false);
});

it("shows the remembered refusal in the chooser's status on mount, then forgets it", async () => {
	// Arrange
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	const status = document.createElement('p');
	status.id = 'status';
	const container = document.createElement('div');
	document.body.append(status, container);
	const choices = [
		{
			organizationId: organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1'),
			organizationName: 'First organization',
			role: 'owner' as const,
		},
	];
	rememberOrganizationSwitchRefusal(window.sessionStorage);
	const firstRoot = createRoot(container);
	const secondRoot = createRoot(container);
	try {
		// Act: the page after the refused switch's reload, then the page after the next reload.
		await React.act(async (): Promise<void> => {
			firstRoot.render(
				React.createElement(PersonOrganizationChoice, { activeOrganizationId: null, choices }),
			);
		});
		const shown = status.textContent;
		await React.act(async (): Promise<void> => firstRoot.unmount());
		status.textContent = '';
		await React.act(async (): Promise<void> => {
			secondRoot.render(
				React.createElement(PersonOrganizationChoice, { activeOrganizationId: null, choices }),
			);
		});

		// Assert
		expect(shown).toBe(organizationSwitchRefusedWords);
		expect(status.textContent).toBe('');
	} finally {
		await React.act(async (): Promise<void> => secondRoot.unmount());
		window.sessionStorage.clear();
		status.remove();
		container.remove();
		vi.unstubAllGlobals();
	}
});
