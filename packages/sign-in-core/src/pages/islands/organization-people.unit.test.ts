// @vitest-environment jsdom

import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { SecondFactorCode } from '#sign-in-core/pages/islands/organization-admin-calls';
import {
	memberAgentItem,
	memberSearchItem,
	OrganizationPeople,
	type OrganizationPeopleTransport,
	type LoadedPeople,
} from '#sign-in-core/pages/islands/organization-people';
import {
	peopleChangeOutcomeFromResponse,
	type PeopleChangeOutcome,
} from '#sign-in-core/pages/islands/organization-people-management';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

import { openDialogAndAdvanceGuard } from './confirmation-test-harness';
import { armDestructiveButton } from './workspace-members-test-harness';

const organizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1');
const otherOrganizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a2');
let root: Root;
beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	document.body.replaceChildren();
	const container = document.createElement('div');
	document.body.append(container);
	root = createRoot(container);
});
afterEach(async () => {
	await React.act(async (): Promise<void> => {
		root.unmount();
	});
	vi.unstubAllGlobals();
});

function deferred(): {
	readonly promise: Promise<unknown>;
	readonly resolve: (reply: unknown) => void;
} {
	let fulfill: ((reply: unknown) => void) | undefined;
	const promise = new Promise<unknown>((resolve): void => {
		fulfill = resolve;
	});
	return {
		promise,
		resolve: (reply: unknown): void => {
			if (fulfill === undefined) throw new Error('Promise not initialized');
			fulfill(reply);
		},
	};
}
function page(email: string, nextOffset: number | null = null): unknown {
	return {
		kind: 'available',
		members: [{ name: 'Test person', email, role: 'member' }],
		memberTotal: 101,
		nextOffset,
		invitations: [{ email: 'invited@example.invalid', role: 'member' }],
	};
}
async function render(
	transport: OrganizationPeopleTransport,
	selectedOrganizationId = organizationId,
	Location?: (people: LoadedPeople) => null,
): Promise<void> {
	await React.act(async (): Promise<void> => {
		root.render(
			React.createElement(OrganizationPeople, {
				organizationId: selectedOrganizationId,
				organizationName: 'Test organization',
				transport,
				...(Location === undefined ? {} : { Location }),
			}),
		);
	});
}
async function openRemovalDialog(): Promise<void> {
	await armDestructiveButton('Remove member@example.invalid');
	expect(document.querySelector('[role="alertdialog"]')).toBeNull();
	await openDialogAndAdvanceGuard(() => click('Confirm remove'));
	expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
		'member@example.invalid',
	);
}
function button(label: string): HTMLButtonElement {
	const found = [...document.querySelectorAll('button')].find(
		(candidate) =>
			candidate.getAttribute('aria-label') === label || candidate.textContent === label,
	);
	if (found === undefined) throw new Error(`Missing button: ${label}`);
	return found;
}
async function click(label: string): Promise<void> {
	await React.act(async (): Promise<void> => {
		button(label).click();
	});
}
function membershipResult(): string {
	return document.querySelector('[aria-label="Membership result"]')?.textContent ?? '';
}

it('marks handled replies only after the member list and lookup result have committed', async () => {
	const observed: string[] = [];
	let tick = 0;
	vi.stubGlobal('performance', {
		now: () => ++tick,
		clearMarks: () => {},
		mark: (name: string): void => {
			if (name === 'organization-people:list-handled')
				observed.push(text('[aria-label="Members"]'));
			if (name === 'organization-people:lookup-handled') observed.push(membershipResult());
		},
	});
	await render(managedTransport({}).transport);
	await click('Look up member@example.invalid');
	expect(observed).toEqual([expect.stringContaining('member@example.invalid'), 'Member · Member']);
});

it('requests page 100 while page 50 is pending and refuses the older response', async () => {
	const held = deferred();
	const offsets: number[] = [];
	const transport: OrganizationPeopleTransport = {
		list: async (request): Promise<unknown> => {
			offsets.push(request.offset);
			return request.offset === 0
				? page('zero@example.invalid', 50)
				: request.offset === 50
					? held.promise
					: page('hundred@example.invalid');
		},
		lookup: async (): Promise<unknown> => ({ kind: 'not-member' }),
	};
	await render(transport);
	await click('Next');
	expect(button('Next').disabled).toBe(false);
	await click('Next');
	expect(offsets).toEqual([0, 50, 100]);
	expect(document.querySelector('[aria-label="Members"]')?.textContent).toContain(
		'hundred@example.invalid',
	);
	await React.act(async (): Promise<void> => {
		held.resolve(page('fifty@example.invalid', 100));
	});
	expect(document.querySelector('[aria-label="Members"]')?.textContent).toContain(
		'hundred@example.invalid',
	);
	expect(document.querySelector('[aria-label="Members"]')?.textContent).not.toContain(
		'fifty@example.invalid',
	);
});
it('picks rows through the checked lookup, clears on a newer request and ignores the late first reply', async () => {
	const held = deferred();
	const emails: string[] = [];
	const transport: OrganizationPeopleTransport = {
		list: async (): Promise<unknown> => page('member@example.invalid'),
		lookup: async (request): Promise<unknown> => {
			emails.push(request.email);
			return request.email === 'member@example.invalid' ? held.promise : { kind: 'invited' };
		},
	};
	await render(transport);
	await click('Look up member@example.invalid');
	expect(membershipResult()).toBe('Looking up…');
	expect(button('Look up').disabled).toBe(true);
	await click('Look up');
	expect(emails).toEqual(['member@example.invalid']);
	await click('Look up invited@example.invalid');
	expect(membershipResult()).toBe('Invited');
	await React.act(async (): Promise<void> => {
		held.resolve({ kind: 'member', role: 'member' });
	});
	expect(membershipResult()).toBe('Invited');
});
it.each(['refused', 'malformed', 'network'] as const)(
	'clears an earlier answer when the next lookup is %s',
	async (ending) => {
		let calls = 0;
		const transport: OrganizationPeopleTransport = {
			list: async (): Promise<unknown> => page('member@example.invalid'),
			lookup: async (): Promise<unknown> => {
				calls += 1;
				if (calls === 1) return { kind: 'member', role: 'owner' };
				if (ending === 'network') throw new Error('Network lost');
				return ending === 'refused' ? { kind: 'refused' } : { kind: 'member', role: 'unknown' };
			},
		};
		await render(transport);
		await click('Look up member@example.invalid');
		expect(membershipResult()).toBe('Member · Owner');
		await click('Look up invited@example.invalid');
		expect(membershipResult()).toBe(
			ending === 'refused' ? 'Lookup refused.' : 'Lookup unavailable. Try again.',
		);
		expect(membershipResult()).not.toContain('Owner');
	},
);
it('disposes both instances when the organization changes and clears field and result', async () => {
	const held = deferred();
	const transport: OrganizationPeopleTransport = {
		list: async (): Promise<unknown> => page('member@example.invalid'),
		lookup: async (): Promise<unknown> => held.promise,
	};
	await render(transport);
	await click('Look up member@example.invalid');
	await render(transport, otherOrganizationId);
	expect(document.querySelector<HTMLInputElement>('#membership-email')?.value).toBe('');
	expect(membershipResult()).toBe('');
	await React.act(async (): Promise<void> => {
		held.resolve({ kind: 'member', role: 'owner' });
	});
	expect(membershipResult()).toBe('');
});

it('clears a displayed result as soon as the email changes and refuses invalid input without a read', async () => {
	let reads = 0;
	const transport: OrganizationPeopleTransport = {
		list: async (): Promise<unknown> => page('member@example.invalid'),
		lookup: async (): Promise<unknown> => {
			reads += 1;
			return { kind: 'member', role: 'member' };
		},
	};
	await render(transport);
	await click('Look up member@example.invalid');
	expect(membershipResult()).toBe('Member · Member');
	const input = document.querySelector<HTMLInputElement>('#membership-email');
	if (input === null) throw new Error('Missing email input');
	await React.act(async (): Promise<void> => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
			input,
			'invalid',
		);
		input.dispatchEvent(new Event('input', { bubbles: true }));
	});
	expect(membershipResult()).toBe('');
	await click('Look up');
	expect(membershipResult()).toBe('Enter a valid email.');
	expect(reads).toBe(1);
});

/** Sign-in's people routes, scripted: each change answers the next outcome in its queue. */
function managedTransport(script: {
	readonly invites?: PeopleChangeOutcome[];
	readonly removals?: PeopleChangeOutcome[];
	readonly verified?: boolean;
}): {
	readonly transport: OrganizationPeopleTransport;
	readonly listed: number[];
	readonly lookups: string[];
	readonly invited: unknown[];
	readonly removed: unknown[];
	readonly verified: SecondFactorCode[];
} {
	const listed: number[] = [];
	const lookups: string[] = [];
	const invited: unknown[] = [];
	const removed: unknown[] = [];
	const verified: SecondFactorCode[] = [];
	const owner = { name: 'Owner person', email: 'owner@example.invalid', role: 'owner' };
	const member = { name: 'Member person', email: 'member@example.invalid', role: 'member' };
	return {
		listed,
		lookups,
		invited,
		removed,
		verified,
		transport: {
			list: async (request): Promise<unknown> => {
				listed.push(request.offset);
				return {
					kind: 'available',
					members: [owner, member],
					memberTotal: 2,
					nextOffset: null,
					invitations: [],
				};
			},
			lookup: async (request): Promise<unknown> => {
				lookups.push(request.email);
				return { kind: 'member', role: 'member' };
			},
			management: {
				invite: async (request): Promise<PeopleChangeOutcome> => {
					invited.push(request);
					return script.invites?.shift() ?? { kind: 'done' };
				},
				removeMember: async (request): Promise<PeopleChangeOutcome> => {
					removed.push(request);
					return script.removals?.shift() ?? { kind: 'done' };
				},
				verifySecondFactor: async (factor): Promise<boolean> => {
					verified.push(factor);
					return script.verified ?? true;
				},
			},
		},
	};
}
function setInput(selector: string, value: string): void {
	const input = document.querySelector<HTMLInputElement>(selector);
	if (input === null) throw new Error(`Missing ${selector}`);
	Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
	input.dispatchEvent(new Event('input', { bubbles: true }));
}
async function invite(email: string): Promise<void> {
	await React.act(async (): Promise<void> => {
		setInput('#invite-email', email);
	});
	await React.act(async (): Promise<void> => {
		document.querySelector<HTMLFormElement>('#invite-person')?.requestSubmit();
	});
}
/** Lets chained replies run, one act-wrapped microtask turn at a time. */
async function until(description: string, condition: () => boolean, turns = 100): Promise<void> {
	if (condition()) return;
	if (turns === 0) throw new Error(`Never happened: ${description}`);
	await React.act(async (): Promise<void> => {
		await Promise.resolve();
	});
	await until(description, condition, turns - 1);
}
function text(selector: string): string {
	return document.querySelector(selector)?.textContent ?? '';
}

it('reads only, with no invite form or remove action, when the page has no management', async () => {
	// Arrange
	const { transport } = managedTransport({});
	const { management: _unused, ...readOnly } = transport;

	// Act
	await render(readOnly);

	// Assert
	expect(document.getElementById('invite-person')).toBeNull();
	expect(document.querySelector('[aria-label^="Remove "]')).toBeNull();
});

it('invites a person as a member, says so and rereads the people list', async () => {
	// Arrange
	const central = managedTransport({});
	await render(central.transport);

	// Act
	await invite(' New@Example.invalid ');
	await until('the invite settled', () => text('#invite-status') !== '');

	// Assert
	expect(central.invited).toEqual([
		{ organizationId, email: 'new@example.invalid', role: 'member' },
	]);
	expect(text('#invite-status')).toBe('Invitation sent to new@example.invalid.');
	expect(central.listed).toEqual([0, 0]);
	expect(document.querySelector<HTMLInputElement>('#invite-email')?.value).toBe('');
});

it('refuses an invalid invite email inline and sends nothing', async () => {
	// Arrange
	const central = managedTransport({});
	await render(central.transport);

	// Act
	await invite('not-an-email');

	// Assert
	expect(central.invited).toEqual([]);
	expect(document.querySelector('#invite-email')?.getAttribute('aria-invalid')).toBe('true');
});

it('shows a refused invite inline in readable words and rereads nothing', async () => {
	// Arrange
	const central = managedTransport({
		invites: [{ kind: 'refused', reason: 'USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION' }],
	});
	await render(central.transport);

	// Act
	await invite('again@example.invalid');
	await until('the invite settled', () => text('#invite-status') !== '');

	// Assert
	expect(document.querySelector('#invite-status')?.getAttribute('role')).toBe('alert');
	expect(text('#invite-status')).toBe('That person already has a pending invitation.');
	expect(central.listed).toEqual([0]);
});

it('when sign-in needs a recent factor, confirms it and sends the same invite once more', async () => {
	// Arrange
	const central = managedTransport({ invites: [{ kind: 'second-factor-required' }] });
	await render(central.transport);

	// Act
	await invite('new@example.invalid');
	await React.act(async () => {
		await vi.dynamicImportSettled();
	});
	await until('the step-up is shown', () => document.getElementById('step-up-app') !== null);
	await React.act(async (): Promise<void> => {
		setInput('#step-up-app-code', '123456');
	});
	await React.act(async (): Promise<void> => {
		document.querySelector<HTMLFormElement>('#step-up-app')?.requestSubmit();
	});
	await until('the invite settled', () => text('#invite-status') !== '');

	// Assert
	expect(central.verified).toEqual([{ factor: 'app', code: '123456' }]);
	expect(central.invited).toHaveLength(2);
	expect(central.invited[1]).toEqual(central.invited[0]);
	expect(text('#invite-status')).toBe('Invitation sent to new@example.invalid.');
	expect(document.getElementById('step-up')).toBeNull();
});

function inviteButton(): HTMLButtonElement {
	const found = document.querySelector('#invite-person button[type="submit"]');
	if (!(found instanceof HTMLButtonElement)) throw new Error('Missing invite button');
	return found;
}
/** An invite and a removal both waiting on the one confirmation sign-in asked for. */
async function overlapInviteAndRemove(central: ReturnType<typeof managedTransport>): Promise<void> {
	await render(central.transport);
	await until('the list loaded', () =>
		text('[aria-label="Members"]').includes('member@example.invalid'),
	);
	await invite('new@example.invalid');
	await React.act(async () => {
		await vi.dynamicImportSettled();
	});
	await until(
		'the invite asks for confirmation',
		() => document.getElementById('step-up') !== null,
	);
	await openRemovalDialog();
	await click('Remove member');
	await until('the removal was refused too', () => central.removed.length === 1);
	await until('both are waiting', () => inviteButton().textContent === 'Sending…', 20);
}

it('cancelling one confirmation shared by an overlapping invite and removal settles both and re-enables both', async () => {
	// Arrange
	const central = managedTransport({
		invites: [{ kind: 'second-factor-required' }],
		removals: [{ kind: 'second-factor-required' }],
	});
	await overlapInviteAndRemove(central);

	// Act
	await click('Cancel');
	await until(
		'both changes settled',
		() => text('#invite-status') !== '' && text('#remove-member-status') !== '',
	);

	// Assert
	expect(document.getElementById('step-up')).toBeNull();
	expect(text('#invite-status')).toBe('Not confirmed; nothing was changed.');
	expect(text('#remove-member-status')).toBe('Not confirmed; nothing was changed.');
	expect(inviteButton().textContent).toBe('Send invite');
	expect(inviteButton().disabled).toBe(false);
	expect(button('Remove member@example.invalid').disabled).toBe(false);
	expect(central.invited).toHaveLength(1);
	expect(central.removed).toHaveLength(1);
	expect(central.verified).toEqual([]);
});

it('confirming once for an overlapping invite and removal sends each once more and settles both', async () => {
	// Arrange
	const central = managedTransport({
		invites: [{ kind: 'second-factor-required' }],
		removals: [{ kind: 'second-factor-required' }],
	});
	await overlapInviteAndRemove(central);

	// Act
	await React.act(async (): Promise<void> => {
		setInput('#step-up-app-code', '123456');
	});
	await React.act(async (): Promise<void> => {
		document.querySelector<HTMLFormElement>('#step-up-app')?.requestSubmit();
	});
	await until(
		'both changes settled',
		() => text('#invite-status') !== '' && text('#remove-member-status') !== '',
	);

	// Assert
	expect(central.verified).toEqual([{ factor: 'app', code: '123456' }]);
	expect(document.getElementById('step-up')).toBeNull();
	expect(central.invited).toHaveLength(2);
	expect(central.removed).toHaveLength(2);
	expect(text('#invite-status')).toBe('Invitation sent to new@example.invalid.');
	expect(text('#remove-member-status')).toBe('member@example.invalid was removed.');
	expect(inviteButton().disabled).toBe(false);
});

it('removes a member only after Remove is confirmed, without looking them up, then rereads the list', async () => {
	// Arrange
	const central = managedTransport({});
	await render(central.transport);
	await until('the list loaded', () =>
		text('[aria-label="Members"]').includes('member@example.invalid'),
	);

	// Act
	await openRemovalDialog();
	const removedBeforeConfirming = central.removed.length;
	await click('Remove member');
	await until('the removal settled', () => text('#remove-member-status') !== '');

	// Assert
	expect(removedBeforeConfirming).toBe(0);
	expect(central.removed).toEqual([{ organizationId, memberIdOrEmail: 'member@example.invalid' }]);
	expect(central.lookups).toEqual([]);
	expect(text('#remove-member-status')).toBe('member@example.invalid was removed.');
	expect(central.listed).toEqual([0, 0]);
	expect(document.querySelector('[aria-label="Remove owner@example.invalid"]')).toBeNull();
});

it('keeps the member when Cancel is chosen, and shows a refused removal inline', async () => {
	// Arrange
	const central = managedTransport({
		removals: [{ kind: 'refused', reason: 'owner-removal-not-allowed' }],
	});
	await render(central.transport);
	await until('the list loaded', () =>
		text('[aria-label="Members"]').includes('member@example.invalid'),
	);

	// Act
	await openRemovalDialog();
	await click('Cancel');
	const removedAfterCancel = central.removed.length;
	await openRemovalDialog();
	await click('Remove member');
	await until('the removal settled', () => text('#remove-member-status') !== '');

	// Assert
	expect(removedAfterCancel).toBe(0);
	expect(document.querySelector('#remove-member-status')?.getAttribute('role')).toBe('alert');
	expect(text('#remove-member-status')).toBe('Owners cannot be removed.');
	expect(central.listed).toEqual([0]);
});

it.each([
	[204, null, { kind: 'done' }],
	[
		403,
		{ code: 'SECOND_FACTOR_REQUIRED', message: 'secondFactorRequired' },
		{ kind: 'second-factor-required' },
	],
	[
		403,
		{ message: 'owner-invitation-not-allowed' },
		{ kind: 'refused', reason: 'owner-invitation-not-allowed' },
	],
	[400, 'not json', { kind: 'refused', reason: 'refused' }],
	[503, { message: 'people-change-intent-unconfirmed' }, { kind: 'unavailable' }],
] as const)('reads a %i people-change answer', (status, body, outcome) => {
	expect(peopleChangeOutcomeFromResponse(status, body)).toEqual(outcome);
});

it('refreshes the shared People listing from either top bar and both failure actions', async () => {
	const list = vi.fn(async () => ({ kind: 'unavailable' }));
	const refreshSlot = document.body.appendChild(document.createElement('div'));
	const phoneRefreshSlot = document.body.appendChild(document.createElement('div'));
	await React.act(async () =>
		root.render(
			React.createElement(OrganizationPeople, {
				organizationId,
				organizationName: 'Research',
				transport: { list, lookup: vi.fn() },
				refreshSlot,
				phoneRefreshSlot,
			}),
		),
	);
	expect(document.querySelector('h1')?.classList.contains('sr-only')).toBe(true);
	expect(list).toHaveBeenCalledTimes(1);
	for (const slot of [refreshSlot, phoneRefreshSlot]) {
		const refresh = slot.querySelector('button');
		if (!refresh) throw new Error('Missing refresh');
		await React.act(async () => refresh.click());
	}
	expect(list).toHaveBeenCalledTimes(3);
	const retryButtons = (): HTMLButtonElement[] =>
		Array.from(document.querySelectorAll('button')).filter(
			(button) => button.textContent === 'Retry',
		);
	expect(retryButtons()).toHaveLength(2);
	await React.act(async () => retryButtons()[0]?.click());
	expect(list).toHaveBeenCalledTimes(4);
	await React.act(async () => retryButtons()[1]?.click());
	expect(list).toHaveBeenCalledTimes(5);
});

it('gives each member an ID the page never reuses, and tells the agent names without emails', async () => {
	const transport: OrganizationPeopleTransport = {
		list: async (request): Promise<unknown> => ({
			kind: 'available',
			members:
				request.offset === 0
					? [
							{ name: 'Ada Example', email: 'ada@example.invalid', role: 'owner' },
							{ name: 'bob@example.invalid', email: 'bob@example.invalid', role: 'member' },
						]
					: [{ name: 'Cy Example', email: 'cy@example.invalid', role: 'member' }],
			memberTotal: 53,
			nextOffset: request.offset === 0 ? 50 : null,
			invitations: [],
		}),
		lookup: async (): Promise<unknown> => ({ kind: 'not-member' }),
	};
	const published: { current: LoadedPeople | null } = { current: null };
	const people = (): LoadedPeople => {
		if (published.current === null) throw new Error('Nothing published');
		return published.current;
	};
	const capture = (loaded: LoadedPeople): null => {
		published.current = loaded;
		return null;
	};
	await render(transport, organizationId, capture);
	const first = people().members;
	const items = first.map(memberAgentItem);
	expect(items.map((item) => item.title)).toEqual(['Ada Example', 'Member']);
	expect(JSON.stringify(items)).not.toContain('@');
	expect(memberSearchItem(first[0] ?? fail()).searchText).toContain('ada@example.invalid');

	// Load more shows the next page; its person gets a new ID, never one already given out.
	await React.act(async () => people().onLoadMore?.());
	const second = people().members;
	expect(second.map((member) => member.name)).toEqual(['Cy Example']);
	expect(people().onLoadMore).toBeUndefined();
	const given = new Set(first.map((member) => member.memberId));
	expect(second.some((member) => given.has(member.memberId))).toBe(false);
	await click('Previous');
	expect(people().members.map((member) => member.memberId)).toEqual([...given]);

	await React.act(async () => people().onSelect(first[1]?.memberId ?? ''));
	expect(people().selected?.email).toBe('bob@example.invalid');
	const highlighted = document.querySelectorAll('[aria-label="Members"] tr[aria-current="true"]');
	expect(highlighted).toHaveLength(1);
	expect(highlighted[0]?.textContent).toContain('bob@example.invalid');
});

function fail(): never {
	throw new Error('Expected a member');
}
