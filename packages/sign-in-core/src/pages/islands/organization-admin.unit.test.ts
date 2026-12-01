// @vitest-environment jsdom
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { fleetAdminCreateWords } from '#sign-in-core/organizations/fleet-admin-create-words';
import { OrganizationAdmin } from '#sign-in-core/pages/islands/organization-admin';
import type {
	OrganizationAdminPorts,
	PersonLinkConnection,
	SecondFactorCode,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import {
	personLinkReconnectCloseCode,
	type PersonLinkSocketEvent,
} from '#sign-in-core/person-link/person-link-calls';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const organizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1');
const firstOperationId = '019a3dce-2000-7000-8000-0000000000a2';
const createdAtMillis = Date.UTC(2026, 10, 22, 9, 30);
const timestamp = new Date(createdAtMillis).toISOString();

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

/** The frame the island sends, as central reads it. */
const sentFrameSchema = z.strictObject({
	kind: z.literal('callCentral'),
	correlationId: z.string(),
	request: z.strictObject({
		call: z.string(),
		envelope: z.strictObject({ target: z.string(), body: z.record(z.string(), z.unknown()) }),
	}),
});

interface SentCall {
	/** Which link carried it, counted from 1 in the order the island opened them. */
	readonly link: number;
	readonly call: string;
	readonly body: Readonly<Record<string, unknown>>;
}

type ScriptedReply =
	| { readonly kind: 'answer'; readonly body: unknown }
	| { readonly kind: 'refuse'; readonly reason: unknown }
	| { readonly kind: 'close'; readonly code: number };

interface ScriptedCentral {
	readonly ports: OrganizationAdminPorts;
	readonly sent: readonly SentCall[];
	readonly linksOpened: () => number;
	readonly linksClosed: readonly number[];
	readonly verified: readonly SecondFactorCode[];
	readonly reloads: () => number;
}

/**
 * Central behind a scripted person link: each sent call is answered by `reply`, in order, on the
 * link that carried it. IDs count up as UUIDv7s, so a fresh operation ID is predictable.
 */
function scriptedCentral(props: {
	readonly reply: (call: SentCall) => ScriptedReply;
	readonly linkOpens?: boolean;
	readonly factorAccepted?: boolean;
	readonly verifySecondFactor?: (factor: SecondFactorCode) => Promise<boolean>;
	readonly confirmPasskey?: () => Promise<boolean>;
	/** Central's replies wait for this, so a test can look at the page mid-load. */
	readonly repliesHeld?: Promise<void>;
	/** Holds a specific sent call's reply so a test can observe in-flight overlap ordering. */
	readonly holdReply?: (call: SentCall) => Promise<void> | undefined;
}): ScriptedCentral {
	const sent: SentCall[] = [];
	const linksClosed: number[] = [];
	const verified: SecondFactorCode[] = [];
	let linksOpened = 0;
	let reloads = 0;
	let nextIdNumber = 0x100;
	const ports: OrganizationAdminPorts = {
		openPersonLink: async (requested): Promise<PersonLinkConnection> => {
			if (requested !== organizationId) throw new Error(`Link opened for ${requested}`);
			if (props.linkOpens === false) return { kind: 'not-opened' };
			linksOpened += 1;
			const link = linksOpened;
			let open = true;
			const replies: { readonly call: SentCall; readonly event: PersonLinkSocketEvent }[] = [];
			return {
				kind: 'open',
				isOpen: (): boolean => open,
				close: (): void => {
					open = false;
					linksClosed.push(link);
				},
				socket: {
					send: (text: string): void => {
						const frame = sentFrameSchema.parse(JSON.parse(text));
						const call: SentCall = {
							link,
							call: frame.request.call,
							body: frame.request.envelope.body,
						};
						sent.push(call);
						const reply = props.reply(call);
						if (reply.kind === 'close') {
							open = false;
							replies.push({ call, event: { kind: 'closed', code: reply.code } });
							return;
						}
						replies.push({
							call,
							event: {
								kind: 'text',
								text: JSON.stringify({
									kind: 'centralCallReply',
									correlationId: frame.correlationId,
									result:
										reply.kind === 'answer'
											? {
													kind: 'answered',
													reply: {
														call: frame.request.call,
														envelope: { target: frame.request.envelope.target, body: reply.body },
													},
												}
											: { kind: 'refused', reason: reply.reason },
								}),
							},
						});
					},
					next: async (): Promise<PersonLinkSocketEvent> => {
						await props.repliesHeld;
						const next = replies.shift();
						if (next === undefined) return { kind: 'closed', code: 1006 };
						await props.holdReply?.(next.call);
						return next.event;
					},
				},
			};
		},
		nextId: (): string => {
			nextIdNumber += 1;
			return `019a3dce-2000-7000-8000-${nextIdNumber.toString(16).padStart(12, '0')}`;
		},
		verifySecondFactor: async (factor: SecondFactorCode): Promise<boolean> => {
			verified.push(factor);
			if (props.verifySecondFactor !== undefined) return props.verifySecondFactor(factor);
			return props.factorAccepted ?? true;
		},
		reload: (): void => {
			reloads += 1;
		},
		...(props.confirmPasskey === undefined ? {} : { confirmPasskey: props.confirmPasskey }),
	};
	return {
		ports,
		sent,
		linksOpened: (): number => linksOpened,
		linksClosed,
		verified,
		reloads: (): number => reloads,
	};
}

const noRecords = { result: 'records', records: [], next: null } as const;
const noWorkspaces = { workspaces: [], next: null } as const;
function overviewDefaultReply(sent: SentCall): ScriptedReply {
	return {
		kind: 'answer',
		body: sent.call === 'listOrganizationWorkspaces' ? noWorkspaces : noRecords,
	};
}
function workspace(workspaceId: string, name: string): unknown {
	return { workspaceId, name, description: '', state: 'active' };
}
const secondFactorRequired = {
	result: 'refused',
	reason: { kind: 'secondFactorRequired', withinSeconds: 300 },
} as const;

async function render(central: ScriptedCentral, showPeopleLink = false): Promise<void> {
	await React.act(async (): Promise<void> => {
		root.render(
			React.createElement(OrganizationAdmin, {
				organizationId,
				organizationName: 'research',
				operationId: firstOperationId,
				showPeopleLink,
				ports: central.ports,
			}),
		);
	});
}

/** Lets the island's chained replies run, one act-wrapped microtask turn at a time. */
async function until(description: string, condition: () => boolean): Promise<void> {
	for (let turn = 0; turn < 200; turn += 1) {
		if (condition()) return;
		// oxlint-disable-next-line no-await-in-loop -- each turn lets the next reply settle.
		await React.act(async (): Promise<void> => {
			await Promise.resolve();
		});
	}
	throw new Error(`Never happened: ${description}`);
}

function status(): string {
	return document.getElementById('status')?.textContent ?? '';
}
function listed(id: string): string[] {
	return Array.from(document.querySelectorAll(`#${id} li`), (entry) => entry.textContent ?? '');
}
function element<TElement extends Element>(
	selector: string,
	kind: abstract new () => TElement,
): TElement {
	const found = document.querySelector(selector);
	if (!(found instanceof kind)) throw new Error(`Missing ${selector}`);
	return found;
}
async function submitCreate(name: string): Promise<void> {
	await React.act(async (): Promise<void> => {
		element('#workspace-name', HTMLInputElement).value = name;
		element('#workspace-description', HTMLTextAreaElement).value = 'notes';
		element('#create-workspace', HTMLFormElement).requestSubmit();
	});
}
async function submitStepUp(form: 'step-up-app' | 'step-up-recovery', code: string): Promise<void> {
	await until('the step-up confirmation is shown', () => document.getElementById(form) !== null);
	await React.act(async (): Promise<void> => {
		element(`#${form} input[name="code"]`, HTMLInputElement).value = code;
		element(`#${form}`, HTMLFormElement).requestSubmit();
	});
}
function creates(central: ScriptedCentral): SentCall[] {
	return central.sent.filter((sent) => sent.call === 'createOrganizationWorkspace');
}

it('lists each change record with its origin, and lists all workspaces with their IDs via listOrganizationWorkspaces', async () => {
	// Arrange
	const firstWorkspaceId = '019a3dce-2000-7000-8000-0000000000b1';
	const olderWorkspaceId = '019a3dce-2000-7000-8000-0000000000b2';
	const machineId = '019a3dce-2000-7000-8000-0000000000c1';
	const base = { requestId: 'request-1', createdAtMillis };
	const records = [
		{
			...base,
			kind: 'organizationProvisioned',
			id: '019a3dce-2000-7000-8000-0000000000d1',
			targetId: organizationId,
			origin: { kind: 'signInProvisioning' },
		},
		{
			...base,
			kind: 'workspaceCreated',
			id: '019a3dce-2000-7000-8000-0000000000d2',
			targetId: firstWorkspaceId,
			origin: { kind: 'person', personId: 'person-owner', permissionChecked: 'workspace:create' },
		},
		{
			...base,
			kind: 'machineAllowanceChanged',
			id: '019a3dce-2000-7000-8000-0000000000d3',
			machineId,
			workspaceId: firstWorkspaceId,
			state: 'active',
			origin: { kind: 'automatic' },
		},
	];
	const central = scriptedCentral({
		reply: (sent): ScriptedReply => {
			if (sent.call === 'readOrganizationChangeRecords')
				return { kind: 'answer', body: { result: 'records', records, next: null } };
			if (sent.call === 'listOrganizationWorkspaces')
				return {
					kind: 'answer',
					body: {
						workspaces: [
							workspace(firstWorkspaceId, 'alpha'),
							workspace(olderWorkspaceId, 'legacy-before-100-records'),
						],
						next: null,
					},
				};
			throw new Error(`Unexpected call ${sent.call}`);
		},
	});

	// Act
	await render(central);
	await until('workspaces were listed', () => listed('workspaces').length === 2);

	// Assert
	expect(listed('change-records')).toEqual([
		`${timestamp} organizationProvisioned ${organizationId} by sign-in`,
		`${timestamp} workspaceCreated ${firstWorkspaceId} by person-owner (workspace:create)`,
		`${timestamp} machineAllowanceChanged ${machineId} ${firstWorkspaceId} (active) automatically in Central`,
	]);
	expect(listed('workspaces')).toEqual([
		`alpha (active)${firstWorkspaceId}`,
		`legacy-before-100-records (active)${olderWorkspaceId}`,
	]);
	expect(central.sent.map((sent) => [sent.link, sent.call])).toEqual([
		[1, 'readOrganizationChangeRecords'],
		[1, 'listOrganizationWorkspaces'],
	]);
	expect(status()).toBe('');
});

it.each([
	{
		name: 'central refuses the read',
		reply: { kind: 'answer', body: { result: 'refused', reason: { kind: 'notPermitted' } } },
		words: 'Central refused: notPermitted',
	},
	{
		name: 'the link refuses the call',
		reply: { kind: 'refuse', reason: { kind: 'wrongTarget' } },
		words: 'Central refused: wrongTarget',
	},
	{
		name: 'central closes the link for a new token',
		reply: { kind: 'close', code: personLinkReconnectCloseCode },
		words: 'Change records are unavailable.',
	},
] satisfies readonly {
	readonly name: string;
	readonly reply: ScriptedReply;
	readonly words: string;
}[])('says why the change records are missing when $name', async ({ reply, words }) => {
	// Arrange
	const central = scriptedCentral({ reply: (): ScriptedReply => reply });

	// Act
	await render(central);
	await until('the load settled', () => status() !== '');

	// Assert
	expect(status()).toBe(words);
	expect(listed('change-records')).toEqual([]);
});

it('says central is unavailable when no person link opens, and sends nothing', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: (): ScriptedReply => ({ kind: 'answer', body: noRecords }),
		linkOpens: false,
	});

	// Act
	await render(central);
	await until('the load settled', () => status() !== '');
	const loadWords = status();
	await submitCreate('alpha');
	await until('the create settled', () => status() !== '' && status() !== loadWords);

	// Assert
	expect(loadWords).toBe('Change records are unavailable.');
	expect(status()).toBe('Central is unavailable. Try again.');
	expect(central.sent).toEqual([]);
});

it('creates a workspace under the page operation ID, says so and reloads', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: (sent): ScriptedReply =>
			sent.call === 'createOrganizationWorkspace'
				? {
						kind: 'answer',
						body: { result: 'created', workspace: workspace(firstOperationId, 'alpha') },
					}
				: overviewDefaultReply(sent),
	});
	await render(central);

	// Act
	await submitCreate('alpha');
	await until('the create settled', () => status() !== '');

	// Assert
	expect(status()).toBe(fleetAdminCreateWords.created);
	expect(central.reloads()).toBe(1);
	expect(creates(central)).toEqual([
		{
			link: 1,
			call: 'createOrganizationWorkspace',
			body: { operationId: firstOperationId, name: 'alpha', description: 'notes' },
		},
	]);
});

it.each([
	{ found: 'this operation under the same name', lookup: 'alpha', created: true },
	{ found: 'this operation under another name', lookup: 'beta', created: false },
	{ found: 'nothing at this operation', lookup: null, created: false },
])(
	'after nameInUse, one lookup that finds $found decides the words',
	async ({ lookup, created }) => {
		// Arrange
		const central = scriptedCentral({
			reply: (sent): ScriptedReply => {
				switch (sent.call) {
					case 'createOrganizationWorkspace':
						return {
							kind: 'answer',
							body: { result: 'refused', reason: { kind: 'nameInUse' } },
						};
					case 'lookupOrganizationWorkspace':
						return {
							kind: 'answer',
							body:
								lookup === null
									? { result: 'absent' }
									: { result: 'found', workspace: workspace(firstOperationId, lookup) },
						};
					default:
						return overviewDefaultReply(sent);
				}
			},
		});
		await render(central);

		// Act
		await submitCreate('alpha');
		await until('the create settled', () => status() !== '');
		const words = status();
		const reloads = central.reloads();
		const lookups = central.sent.filter((sent) => sent.call === 'lookupOrganizationWorkspace');
		await submitCreate('alpha');
		await until('the second create was sent', () => creates(central).length === 2);

		// Assert
		expect(words).toBe(created ? fleetAdminCreateWords.created : fleetAdminCreateWords.nameInUse);
		expect(reloads).toBe(created ? 1 : 0);
		expect(lookups.map((sent) => sent.body)).toEqual([{ workspaceId: firstOperationId }]);
		// A create answered nameInUse by another workspace needs a fresh operation ID.
		const [first, second] = creates(central).map((sent) => sent.body['operationId']);
		expect(first).toBe(firstOperationId);
		expect(second === firstOperationId).toBe(created);
	},
);

it.each([
	{ ending: 'its link closes', lookup: { kind: 'close', code: personLinkReconnectCloseCode } },
	{ ending: 'the link refuses it', lookup: { kind: 'refuse', reason: { kind: 'wrongTarget' } } },
	{
		ending: 'central refuses it',
		lookup: { kind: 'answer', body: { result: 'refused', reason: { kind: 'notPermitted' } } },
	},
] satisfies readonly { readonly ending: string; readonly lookup: ScriptedReply }[])(
	'after nameInUse, a lookup that gets no answer because $ending keeps the operation ID for the next create',
	async ({ lookup }) => {
		// Arrange: an earlier send may have created this operation's workspace; the lookup that
		// would tell is interrupted.
		const central = scriptedCentral({
			reply: (sent): ScriptedReply => {
				switch (sent.call) {
					case 'createOrganizationWorkspace':
						return { kind: 'answer', body: { result: 'refused', reason: { kind: 'nameInUse' } } };
					case 'lookupOrganizationWorkspace':
						return lookup;
					default:
						return overviewDefaultReply(sent);
				}
			},
		});
		await render(central);

		// Act
		await submitCreate('alpha');
		await until('the create settled', () => status() !== '');
		const words = status();
		await submitCreate('alpha');
		await until('the second create was sent', () => creates(central).length === 2);

		// Assert: not reported as a name collision, and the same operation goes again.
		expect(words).toBe(
			'Central could not confirm whether this request already created the workspace. Try again; it will not create two.',
		);
		expect(central.reloads()).toBe(0);
		expect(creates(central).map((sent) => sent.body['operationId'])).toEqual([
			firstOperationId,
			firstOperationId,
		]);
	},
);

it('says a conflict and sends the next create under a fresh operation ID', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: (sent): ScriptedReply =>
			sent.call === 'createOrganizationWorkspace'
				? { kind: 'answer', body: { result: 'refused', reason: { kind: 'conflict' } } }
				: overviewDefaultReply(sent),
	});
	await render(central);

	// Act
	await submitCreate('alpha');
	await until('the create settled', () => status() !== '');
	const words = status();
	await submitCreate('alpha');
	await until('the second create was sent', () => creates(central).length === 2);

	// Assert
	expect(words).toBe(fleetAdminCreateWords.conflict);
	const [first, second] = creates(central).map((sent) => sent.body['operationId']);
	expect(first).toBe(firstOperationId);
	expect(second).not.toBe(firstOperationId);
	expect(central.reloads()).toBe(0);
});

it.each(['step-up-app', 'step-up-recovery'] as const)(
	'after secondFactorRequired and a confirmed %s, retries the create once on a new link',
	async (form) => {
		// Arrange
		const central = scriptedCentral({
			reply: (sent): ScriptedReply => {
				if (sent.call !== 'createOrganizationWorkspace') return overviewDefaultReply(sent);
				return sent.link === 1
					? { kind: 'answer', body: secondFactorRequired }
					: {
							kind: 'answer',
							body: { result: 'created', workspace: workspace(firstOperationId, 'alpha') },
						};
			},
		});
		await render(central);

		// Act
		await submitCreate('alpha');
		await submitStepUp(form, '123456');
		await until('the create settled', () => status() !== '');

		// Assert
		expect(central.verified).toEqual([
			{ factor: form === 'step-up-app' ? 'app' : 'recovery', code: '123456' },
		]);
		expect(central.linksOpened()).toBe(2);
		expect(central.linksClosed).toEqual([1]);
		expect(creates(central).map((sent) => [sent.link, sent.body['operationId']])).toEqual([
			[1, firstOperationId],
			[2, firstOperationId],
		]);
		expect(status()).toBe(fleetAdminCreateWords.created);
		expect(central.reloads()).toBe(1);
		expect(document.getElementById('step-up')).toBeNull();
	},
);

it('retries only once: a second secondFactorRequired is reported, not confirmed again', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: (sent): ScriptedReply =>
			sent.call === 'createOrganizationWorkspace'
				? { kind: 'answer', body: secondFactorRequired }
				: overviewDefaultReply(sent),
	});
	await render(central);

	// Act
	await submitCreate('alpha');
	await submitStepUp('step-up-app', '123456');
	await until('the create settled', () => status() !== '');

	// Assert
	expect(status()).toBe('Central refused: secondFactorRequired');
	expect(creates(central)).toHaveLength(2);
	expect(central.verified).toHaveLength(1);
	expect(document.getElementById('step-up')).toBeNull();
});

it('cancelling step-up confirmation sends nothing more and opens no new link', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: (sent): ScriptedReply =>
			sent.call === 'createOrganizationWorkspace'
				? { kind: 'answer', body: secondFactorRequired }
				: overviewDefaultReply(sent),
	});
	await render(central);

	// Act
	await submitCreate('alpha');
	await until('the step-up confirmation is shown', () =>
		Boolean(document.getElementById('step-up-cancel')),
	);
	await React.act(async (): Promise<void> => {
		element('#step-up-cancel', HTMLButtonElement).click();
	});
	await until('the create settled', () => status() !== '');

	// Assert
	expect(status()).toBe('Not confirmed; nothing was sent.');
	expect(creates(central)).toHaveLength(1);
	expect(central.linksOpened()).toBe(1);
	expect(central.reloads()).toBe(0);
	expect(document.getElementById('step-up')).toBeNull();
});

it('shows visible pending state and inline error feedback in StepUpConfirmation when verification fails', async () => {
	// Arrange
	const pendingVerification = Promise.withResolvers<boolean>();
	const central = scriptedCentral({
		reply: (sent): ScriptedReply =>
			sent.call === 'createOrganizationWorkspace'
				? { kind: 'answer', body: secondFactorRequired }
				: overviewDefaultReply(sent),
		verifySecondFactor: () => pendingVerification.promise,
	});
	await render(central);

	// Act: submit a bad code and observe pending feedback while in flight
	await submitCreate('alpha');
	await submitStepUp('step-up-app', '000000');
	expect(document.getElementById('step-up')?.getAttribute('aria-busy')).toBe('true');
	expect(element('#step-up-app button', HTMLButtonElement).disabled).toBe(true);
	expect(element('#step-up-app button', HTMLButtonElement).textContent).toBe('Confirming…');

	// Resolve as refused: prompt stays open with inline error, nothing sent to central
	await React.act(async (): Promise<void> => {
		pendingVerification.resolve(false);
		await Promise.resolve();
	});
	await until('step-up error is shown', () => document.getElementById('step-up-error') !== null);
	expect(document.getElementById('step-up-error')?.textContent).toContain("wasn't accepted");
	expect(document.getElementById('step-up')).not.toBeNull();
	expect(creates(central)).toHaveLength(1);
	expect(central.linksOpened()).toBe(1);

	// Cancel closes the prompt cleanly
	await React.act(async (): Promise<void> => {
		element('#step-up-cancel', HTMLButtonElement).click();
	});
	await until('cancel settled', () => status() === 'Not confirmed; nothing was sent.');
	expect(document.getElementById('step-up')).toBeNull();
});

it('clears a stale error banner immediately when starting the next create submission', async () => {
	// Arrange: first create fails with closed link, second create triggers step-up so status stays visible while awaiting confirmation
	let attempt = 0;
	const central = scriptedCentral({
		reply: (sent): ScriptedReply => {
			if (sent.call !== 'createOrganizationWorkspace') return overviewDefaultReply(sent);
			attempt += 1;
			return attempt === 1
				? { kind: 'close', code: personLinkReconnectCloseCode }
				: { kind: 'answer', body: secondFactorRequired };
		},
	});
	await render(central);

	// Act: first create leaves stale error banner
	await submitCreate('alpha');
	await until('the first create failed', () => status() === 'Central is unavailable. Try again.');

	// Second create clears stale status before step-up appears
	await submitCreate('alpha');
	await until('step-up shown', () => document.getElementById('step-up') !== null);
	expect(status()).toBe('');
});

it('after the link closes for a new token, says unavailable and repeats the same operation on a new link', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: (sent): ScriptedReply => {
			if (sent.call !== 'createOrganizationWorkspace') return overviewDefaultReply(sent);
			return sent.link === 1
				? { kind: 'close', code: personLinkReconnectCloseCode }
				: {
						kind: 'answer',
						body: { result: 'created', workspace: workspace(firstOperationId, 'alpha') },
					};
		},
	});
	await render(central);

	// Act
	await submitCreate('alpha');
	await until('the create settled', () => status() !== '');
	const words = status();
	await submitCreate('alpha');
	await until('the repeated create settled', () => status() !== '' && status() !== words);

	// Assert
	expect(words).toBe('Central is unavailable. Try again.');
	expect(creates(central).map((sent) => [sent.link, sent.body['operationId']])).toEqual([
		[1, firstOperationId],
		[2, firstOperationId],
	]);
	expect(status()).toBe(fleetAdminCreateWords.created);
});

it('shows the People link pointing to /people only when the page allows it', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: (sent): ScriptedReply => overviewDefaultReply(sent),
	});

	// Act
	await render(central, true);

	// Assert
	expect(document.querySelector('a')?.getAttribute('href')).toBe('/people');
	await render(central, false);
	expect(document.querySelector('a')).toBeNull();
});

it('lays each change record out by part, with the readable event and origin as their labels', async () => {
	// Arrange
	const records = [
		{
			kind: 'machineRevoked',
			id: '019a3dce-2000-7000-8000-0000000000d4',
			requestId: 'request-2',
			createdAtMillis,
			targetId: '019a3dce-2000-7000-8000-0000000000c2',
			origin: { kind: 'person', personId: 'person-owner', permissionChecked: 'machine:revoke' },
		},
		{
			kind: 'organizationProvisioned',
			id: '019a3dce-2000-7000-8000-0000000000d5',
			requestId: 'request-3',
			createdAtMillis,
			targetId: organizationId,
			origin: { kind: 'signInProvisioning' },
		},
	];
	const central = scriptedCentral({
		reply: (sent): ScriptedReply =>
			sent.call === 'readOrganizationChangeRecords'
				? { kind: 'answer', body: { result: 'records', records, next: null } }
				: overviewDefaultReply(sent),
	});

	// Act
	await render(central);
	await until('the records were listed', () => listed('change-records').length === 2);
	const lines = Array.from(document.querySelectorAll('#change-records li'), (line) => ({
		time: line.querySelector('time')?.getAttribute('dateTime'),
		labels: Array.from(line.querySelectorAll('[title]'), (part) => part.getAttribute('title')),
	}));

	// Assert
	expect(lines).toEqual([
		{
			time: timestamp,
			labels: [timestamp, 'Machine revoked', 'Person person-owner · machine:revoke'],
		},
		{ time: timestamp, labels: [timestamp, 'Organization provisioned', 'Sign-in provisioning'] },
	]);
	expect(listed('change-records')).toEqual([
		`${timestamp} machineRevoked 019a3dce-2000-7000-8000-0000000000c2 by person-owner (machine:revoke)`,
		`${timestamp} organizationProvisioned ${organizationId} by sign-in`,
	]);
});

function createdAnswer(sent: SentCall): ScriptedReply {
	if (sent.call !== 'createOrganizationWorkspace') return overviewDefaultReply(sent);
	return sent.link === 1
		? { kind: 'answer', body: secondFactorRequired }
		: {
				kind: 'answer',
				body: { result: 'created', workspace: workspace(firstOperationId, 'alpha') },
			};
}
async function clickPasskey(): Promise<void> {
	await until('the step-up confirmation is shown', () =>
		Boolean(document.getElementById('step-up-passkey')),
	);
	await React.act(async (): Promise<void> => {
		element('#step-up-passkey', HTMLButtonElement).click();
	});
}

it('offers no passkey confirmation when the page has no passkey port', async () => {
	// Arrange
	const central = scriptedCentral({ reply: createdAnswer });
	await render(central);

	// Act
	await submitCreate('alpha');
	await until(
		'the step-up confirmation is shown',
		() => document.getElementById('step-up') !== null,
	);

	// Assert
	expect(document.getElementById('step-up-passkey')).toBeNull();
});

it('after secondFactorRequired, a confirmed passkey retries the create once on a new link without any code', async () => {
	// Arrange
	let passkeyConfirmations = 0;
	const central = scriptedCentral({
		reply: createdAnswer,
		confirmPasskey: async (): Promise<boolean> => {
			passkeyConfirmations += 1;
			return true;
		},
	});
	await render(central);

	// Act
	await submitCreate('alpha');
	await clickPasskey();
	await until('the create settled', () => status() !== '');

	// Assert
	expect(passkeyConfirmations).toBe(1);
	expect(central.verified).toEqual([]);
	expect(creates(central).map((sent) => [sent.link, sent.body['operationId']])).toEqual([
		[1, firstOperationId],
		[2, firstOperationId],
	]);
	expect(status()).toBe(fleetAdminCreateWords.created);
	expect(document.getElementById('step-up')).toBeNull();
});

it('disables every step-up control while the passkey confirms, then keeps the prompt open with an inline error when it fails', async () => {
	// Arrange
	const passkey = Promise.withResolvers<boolean>();
	const central = scriptedCentral({ reply: createdAnswer, confirmPasskey: () => passkey.promise });
	await render(central);

	// Act
	await submitCreate('alpha');
	await clickPasskey();
	const pendingControls = Array.from(
		document.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
			'#step-up button, #step-up input',
		),
		(control) => control.disabled,
	);
	const pendingLabel = element('#step-up-passkey', HTMLButtonElement).textContent;
	await React.act(async (): Promise<void> => {
		passkey.resolve(false);
		await Promise.resolve();
	});
	await until(
		'the step-up error is shown',
		() => document.getElementById('step-up-error') !== null,
	);

	// Assert
	expect(pendingControls.length).toBeGreaterThan(4);
	expect(pendingControls.every((disabled) => disabled)).toBe(true);
	expect(pendingLabel).toBe('Confirming…');
	expect(document.getElementById('step-up-error')?.textContent).toContain(
		"Passkey confirmation didn't complete",
	);
	expect(element('#step-up-passkey', HTMLButtonElement).disabled).toBe(false);
	expect(creates(central)).toHaveLength(1);
	expect(central.linksOpened()).toBe(1);
});

it('treats a passkey confirmation that throws as not confirmed and sends nothing more', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: createdAnswer,
		confirmPasskey: async (): Promise<boolean> => {
			throw new Error('authenticator gone');
		},
	});
	await render(central);

	// Act
	await submitCreate('alpha');
	await clickPasskey();
	await until(
		'the step-up error is shown',
		() => document.getElementById('step-up-error') !== null,
	);

	// Assert
	expect(document.getElementById('step-up-error')?.textContent).toBe(
		"Couldn't confirm right now. Try again, or cancel.",
	);
	expect(creates(central)).toHaveLength(1);
});

const enrollmentId = '019a3dce-2000-7000-8000-0000000000e1';
function revokes(central: ScriptedCentral): SentCall[] {
	return central.sent.filter((sent) => sent.call === 'revokeOrganizationMachineEnrollment');
}
async function submitRevoke(id: string): Promise<void> {
	await React.act(async (): Promise<void> => {
		element('#revoke-enrollment-id', HTMLInputElement).value = id;
		element('#revoke-machine', HTMLFormElement).requestSubmit();
	});
}
function revokeAnswering(answer: ScriptedReply): (sent: SentCall) => ScriptedReply {
	return (sent: SentCall): ScriptedReply =>
		sent.call === 'revokeOrganizationMachineEnrollment' ? answer : overviewDefaultReply(sent);
}

it('revokes a machine enrollment under a fresh operation ID, says so and rereads the overview in place', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: revokeAnswering({ kind: 'answer', body: { result: 'revoked' } }),
	});
	await render(central);
	await until('the overview loaded', () => central.sent.length === 2);

	// Act
	await submitRevoke(enrollmentId);
	await until('the revoke settled', () => status() !== '');
	await until('the overview was read again', () => central.sent.length === 5);

	// Assert
	expect(status()).toBe('Machine enrollment revoked.');
	const [revoke] = revokes(central);
	expect(revoke?.body['enrollmentId']).toBe(enrollmentId);
	expect(revoke?.body['operationId']).not.toBe(firstOperationId);
	expect(central.sent.slice(3).map((sent) => sent.call)).toEqual([
		'readOrganizationChangeRecords',
		'listOrganizationWorkspaces',
	]);
	expect(central.reloads()).toBe(0);
	expect(element('#revoke-enrollment-id', HTMLInputElement).value).toBe('');
});

it.each([
	{ result: 'notFound', words: 'No active enrollment matched that ID.' },
	{ result: 'alreadyEnded', words: 'That machine enrollment was already ended.' },
])('says $words when central answers $result, and rereads nothing', async ({ result, words }) => {
	// Arrange
	const central = scriptedCentral({ reply: revokeAnswering({ kind: 'answer', body: { result } }) });
	await render(central);

	// Act
	await submitRevoke(enrollmentId);
	await until('the revoke settled', () => status() !== '');

	// Assert
	expect(status()).toBe(words);
	expect(revokes(central)).toHaveLength(1);
	expect(central.sent.filter((sent) => sent.call === 'readOrganizationChangeRecords')).toHaveLength(
		1,
	);
});

it('refuses an enrollment ID that is not a UUIDv7 inline and sends nothing', async () => {
	// Arrange
	const central = scriptedCentral({ reply: overviewDefaultReply });
	await render(central);

	// Act
	await submitRevoke('not-an-enrollment');

	// Assert
	expect(element('#revoke-enrollment-id', HTMLInputElement).getAttribute('aria-invalid')).toBe(
		'true',
	);
	expect(revokes(central)).toEqual([]);
});

it('after secondFactorRequired and a confirmed app code, retries the revoke once on a new link under the same operation ID', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: (sent): ScriptedReply => {
			if (sent.call !== 'revokeOrganizationMachineEnrollment') return overviewDefaultReply(sent);
			return sent.link === 1
				? { kind: 'answer', body: secondFactorRequired }
				: { kind: 'answer', body: { result: 'revoked' } };
		},
	});
	await render(central);

	// Act
	await submitRevoke(enrollmentId);
	await submitStepUp('step-up-app', '123456');
	await until('the revoke settled', () => status() !== '');

	// Assert
	const sentRevokes = revokes(central);
	expect(sentRevokes.map((sent) => sent.link)).toEqual([1, 2]);
	expect(sentRevokes[1]?.body).toEqual(sentRevokes[0]?.body);
	expect(central.linksClosed).toEqual([1]);
	expect(status()).toBe('Machine enrollment revoked.');
});

it('cancelling the revoke step-up sends nothing more', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: revokeAnswering({ kind: 'answer', body: secondFactorRequired }),
	});
	await render(central);

	// Act
	await submitRevoke(enrollmentId);
	await until('the step-up confirmation is shown', () =>
		Boolean(document.getElementById('step-up-cancel')),
	);
	await React.act(async (): Promise<void> => {
		element('#step-up-cancel', HTMLButtonElement).click();
	});
	await until('the revoke settled', () => status() !== '');

	// Assert
	expect(status()).toBe('Not confirmed; nothing was sent.');
	expect(revokes(central)).toHaveLength(1);
	expect(central.linksOpened()).toBe(1);
});

it('repeats a revoke that got no answer under the same operation ID', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: (sent): ScriptedReply => {
			if (sent.call !== 'revokeOrganizationMachineEnrollment') return overviewDefaultReply(sent);
			return sent.link === 1
				? { kind: 'close', code: personLinkReconnectCloseCode }
				: { kind: 'answer', body: { result: 'revoked' } };
		},
	});
	await render(central);

	// Act
	await submitRevoke(enrollmentId);
	await until('the first revoke settled', () => status() !== '');
	const words = status();
	await submitRevoke(enrollmentId);
	await until('the repeated revoke settled', () => status() !== '' && status() !== words);

	// Assert
	expect(words).toBe('Central is unavailable. Try again.');
	const [first, second] = revokes(central).map((sent) => sent.body['operationId']);
	expect(second).toBe(first);
	expect(status()).toBe('Machine enrollment revoked.');
});

it('shows busy placeholders, not empty lists, until the overview answers', async () => {
	// Arrange
	const repliesHeld = Promise.withResolvers<void>();
	const central = scriptedCentral({
		reply: (sent): ScriptedReply =>
			sent.call === 'listOrganizationWorkspaces'
				? {
						kind: 'answer',
						body: { workspaces: [workspace(firstOperationId, 'alpha')], next: null },
					}
				: overviewDefaultReply(sent),
		repliesHeld: repliesHeld.promise,
	});

	// Act
	await render(central);
	const placeholdersWhileLoading = Array.from(
		document.querySelectorAll('[aria-busy="true"]'),
		(placeholder) => placeholder.getAttribute('aria-label'),
	);
	const listedWhileLoading = listed('workspaces').length + listed('change-records').length;
	await React.act(async (): Promise<void> => {
		repliesHeld.resolve();
	});
	await until('workspaces were listed', () => listed('workspaces').length === 1);

	// Assert
	expect(placeholdersWhileLoading).toEqual(['Loading workspaces', 'Loading change records']);
	expect(listedWhileLoading).toBe(0);
	expect(document.querySelectorAll('[aria-busy="true"]')).toHaveLength(0);
});

/** Lets every queued reply and its follow-up run, so both changes are waiting on the prompt. */
async function settleReplies(turns = 30): Promise<void> {
	if (turns === 0) return;
	await React.act(async (): Promise<void> => {
		await Promise.resolve();
	});
	await settleReplies(turns - 1);
}
function createButton(): HTMLButtonElement {
	return element('#create-workspace button[type="submit"]', HTMLButtonElement);
}
function revokeButton(): HTMLButtonElement {
	return element('#revoke-machine button[type="submit"]', HTMLButtonElement);
}
/** Central refuses both changes on the first link for a stale factor, then accepts them. */
function overlappingCentral(): ScriptedCentral {
	return scriptedCentral({
		reply: (sent): ScriptedReply => {
			if (
				sent.call !== 'createOrganizationWorkspace' &&
				sent.call !== 'revokeOrganizationMachineEnrollment'
			)
				return overviewDefaultReply(sent);
			if (sent.link === 1) return { kind: 'answer', body: secondFactorRequired };
			return sent.call === 'createOrganizationWorkspace'
				? {
						kind: 'answer',
						body: { result: 'created', workspace: workspace(firstOperationId, 'alpha') },
					}
				: { kind: 'answer', body: { result: 'revoked' } };
		},
	});
}
async function overlapCreateAndRevoke(central: ScriptedCentral): Promise<void> {
	await render(central);
	await until('the overview loaded', () => central.sent.length === 2);
	await submitCreate('alpha');
	await until(
		'the create asks for confirmation',
		() => document.getElementById('step-up') !== null,
	);
	await submitRevoke(enrollmentId);
	await until('the revoke was refused too', () => revokes(central).length === 1);
	await settleReplies();
}

it('cancelling one confirmation shared by an overlapping create and revoke settles both and re-enables both forms', async () => {
	// Arrange
	const central = overlappingCentral();
	await overlapCreateAndRevoke(central);
	const busyBeforeCancel = [createButton().disabled, revokeButton().disabled];

	// Act
	await React.act(async (): Promise<void> => {
		element('#step-up-cancel', HTMLButtonElement).click();
	});
	await until('both changes settled', () => !createButton().disabled && !revokeButton().disabled);

	// Assert
	expect(busyBeforeCancel).toEqual([true, true]);
	expect(document.getElementById('step-up')).toBeNull();
	expect(status()).toBe('Not confirmed; nothing was sent.');
	expect(revokeButton().textContent).toBe('Revoke machine');
	expect(creates(central)).toHaveLength(1);
	expect(revokes(central)).toHaveLength(1);
	expect(central.linksOpened()).toBe(1);
	expect(central.reloads()).toBe(0);
});

it('confirming once for an overlapping create and revoke retries both on a new link and settles both', async () => {
	// Arrange
	const central = overlappingCentral();
	await overlapCreateAndRevoke(central);

	// Act
	await submitStepUp('step-up-app', '123456');
	await until(
		'both changes settled',
		() => central.reloads() === 1 && revokes(central).length === 2 && !revokeButton().disabled,
	);
	await settleReplies();

	// Assert
	expect(central.verified).toEqual([{ factor: 'app', code: '123456' }]);
	expect(document.getElementById('step-up')).toBeNull();
	expect(creates(central).map((sent) => sent.link)).toEqual([1, 2]);
	expect(revokes(central).map((sent) => sent.link > 1)).toEqual([false, true]);
	expect(revokes(central)[1]?.body).toEqual(revokes(central)[0]?.body);
	expect(createButton().disabled).toBe(false);
	expect(revokeButton().disabled).toBe(false);
});

it('defers the workspace-create reload until a delayed overlapping machine revoke settles as revoked', async () => {
	// Arrange
	const revokeReply = Promise.withResolvers<void>();
	const central = scriptedCentral({
		reply: (sent): ScriptedReply => {
			if (
				sent.call !== 'createOrganizationWorkspace' &&
				sent.call !== 'revokeOrganizationMachineEnrollment'
			)
				return overviewDefaultReply(sent);
			if (sent.link === 1) return { kind: 'answer', body: secondFactorRequired };
			return sent.call === 'createOrganizationWorkspace'
				? {
						kind: 'answer',
						body: { result: 'created', workspace: workspace(firstOperationId, 'alpha') },
					}
				: { kind: 'answer', body: { result: 'revoked' } };
		},
		holdReply: (call) =>
			call.link > 1 && call.call === 'revokeOrganizationMachineEnrollment'
				? revokeReply.promise
				: undefined,
	});
	await overlapCreateAndRevoke(central);

	// Act: confirm once; create succeeds while revoke is still waiting on Central
	await submitStepUp('step-up-app', '123456');
	await until(
		'create settled while revoke stayed in flight',
		() => !createButton().disabled && revokes(central).length === 2,
	);
	await settleReplies();

	// Assert: no reload yet and link 2 remains open while revoke waits
	expect(central.reloads()).toBe(0);
	expect(central.linksClosed).not.toContain(2);
	expect(revokeButton().disabled).toBe(true);

	// Act: release the held revoke reply
	await React.act(async (): Promise<void> => {
		revokeReply.resolve();
		await Promise.resolve();
	});
	await until('revoke settled and deferred reload ran', () => central.reloads() === 1);
	await settleReplies();

	// Assert: revoke outcome surfaced and both controls settled before reload
	expect(status()).toBe('Machine enrollment revoked.');
	expect(revokeButton().disabled).toBe(false);
	expect(central.reloads()).toBe(1);
});

it('keeps a non-revoked overlapping machine outcome visible instead of wiping it with a create reload', async () => {
	// Arrange
	const revokeReply = Promise.withResolvers<void>();
	const central = scriptedCentral({
		reply: (sent): ScriptedReply => {
			if (
				sent.call !== 'createOrganizationWorkspace' &&
				sent.call !== 'revokeOrganizationMachineEnrollment'
			)
				return overviewDefaultReply(sent);
			if (sent.link === 1) return { kind: 'answer', body: secondFactorRequired };
			return sent.call === 'createOrganizationWorkspace'
				? {
						kind: 'answer',
						body: { result: 'created', workspace: workspace(firstOperationId, 'alpha') },
					}
				: { kind: 'answer', body: { result: 'notFound' } };
		},
		holdReply: (call) =>
			call.link > 1 && call.call === 'revokeOrganizationMachineEnrollment'
				? revokeReply.promise
				: undefined,
	});
	await overlapCreateAndRevoke(central);

	// Act
	await submitStepUp('step-up-app', '123456');
	await until(
		'create settled while revoke stayed in flight',
		() => !createButton().disabled && revokes(central).length === 2,
	);
	await React.act(async (): Promise<void> => {
		revokeReply.resolve();
		await Promise.resolve();
	});
	await until('revoke settled', () => !revokeButton().disabled);
	await settleReplies();

	// Assert: revoke refusal/notFound stays on screen and overview rereads in place without reloading
	expect(status()).toBe('No active enrollment matched that ID.');
	expect(central.reloads()).toBe(0);
});
