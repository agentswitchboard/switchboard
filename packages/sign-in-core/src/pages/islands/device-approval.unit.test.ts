// @vitest-environment jsdom
import { AuthProvider, passkeyPlugin, twoFactorPlugin } from '@agent-collaboration/auth-ui';
import { passkeyClient } from '@better-auth/passkey/client';
import { QueryClient } from '@tanstack/react-query';
import { twoFactorClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { DeviceApprovalPageState } from '#sign-in-core/contracts/device-approval-state';
import { uuid7Schema } from '#sign-in-core/contracts/sign-in-platform';
import {
	DeviceApproval,
	type DeviceApprovalMode,
} from '#sign-in-core/pages/islands/device-approval';
import type {
	PersonLinkCallPorts,
	PersonLinkConnection,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import type { PersonLinkSocketEvent } from '#sign-in-core/person-link/person-link-calls';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const organizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1');
const reviewState = {
	kind: 'review',
	userCode: 'ABCDEFGH',
	machineLabel: 'build-mac',
	organizationName: 'research',
	organizationId,
} as const satisfies DeviceApprovalPageState;
const unavailableWords = "Couldn't load workspaces. Reload this page to try again.";
const uuidV7Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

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
	readonly call: string;
	readonly target: string;
	readonly body: Readonly<Record<string, unknown>>;
}

type ScriptedReply =
	| { readonly kind: 'answer'; readonly body: unknown }
	| { readonly kind: 'refuse'; readonly reason: unknown };

interface ScriptedCentral {
	readonly ports: PersonLinkCallPorts;
	readonly sent: readonly SentCall[];
	readonly linksOpened: () => number;
	readonly linksClosed: () => number;
}

/** Central behind a scripted person link: each sent call is answered by `reply`, in order. */
function scriptedCentral(props: {
	readonly reply: (call: SentCall, index: number) => ScriptedReply;
	readonly linkOpens?: boolean;
}): ScriptedCentral {
	const sent: SentCall[] = [];
	let linksOpened = 0;
	let linksClosed = 0;
	let nextIdNumber = 0x100;
	const ports: PersonLinkCallPorts = {
		openPersonLink: async (requested): Promise<PersonLinkConnection> => {
			if (requested !== organizationId) throw new Error(`Link opened for ${requested}`);
			if (props.linkOpens === false) return { kind: 'not-opened' };
			linksOpened += 1;
			let open = true;
			const replies: PersonLinkSocketEvent[] = [];
			return {
				kind: 'open',
				isOpen: (): boolean => open,
				close: (): void => {
					if (open) linksClosed += 1;
					open = false;
				},
				socket: {
					send: (text: string): void => {
						const frame = sentFrameSchema.parse(JSON.parse(text));
						const call: SentCall = {
							call: frame.request.call,
							target: frame.request.envelope.target,
							body: frame.request.envelope.body,
						};
						const reply = props.reply(call, sent.length);
						sent.push(call);
						replies.push({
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
						});
					},
					next: async (): Promise<PersonLinkSocketEvent> =>
						replies.shift() ?? { kind: 'closed', code: 1006 },
				},
			};
		},
		nextId: (): string => {
			nextIdNumber += 1;
			return `019a3dce-2000-7000-8000-${nextIdNumber.toString(16).padStart(12, '0')}`;
		},
	};
	return {
		ports,
		sent,
		linksOpened: (): number => linksOpened,
		linksClosed: (): number => linksClosed,
	};
}

function workspace(
	workspaceId: string,
	name: string,
	state: 'active' | 'archiving' | 'archived' = 'active',
): unknown {
	return { workspaceId, name, description: '', state };
}

function interactive(central: ScriptedCentral): DeviceApprovalMode {
	return { kind: 'interactive', personLink: central.ports, onSessionEnded: (): void => {} };
}

async function render(state: DeviceApprovalPageState, mode: DeviceApprovalMode): Promise<void> {
	await React.act(async (): Promise<void> => {
		root.render(React.createElement(DeviceApproval, { state, mode }));
	});
}

/** Lets the island's chained replies run, one act-wrapped microtask turn at a time. */
async function until(description: string, condition: () => boolean, turns = 200): Promise<void> {
	if (condition()) return;
	if (turns === 0) throw new Error(`Never happened: ${description}`);
	await React.act(async (): Promise<void> => {
		await Promise.resolve();
	});
	await until(description, condition, turns - 1);
}

function button(id: string): HTMLButtonElement {
	const found = document.getElementById(id);
	if (!(found instanceof HTMLButtonElement)) throw new Error(`Missing #${id}`);
	return found;
}
function offeredWorkspaces(): string[] {
	return Array.from(
		document.querySelectorAll('fieldset label'),
		(label) => label.textContent ?? '',
	);
}
function pageText(): string {
	return document.body.textContent ?? '';
}

it('lists every page of workspaces over the person link and offers only the active ones', async () => {
	// Arrange
	const first = '019a3dce-2000-7000-8000-0000000000b1';
	const archived = '019a3dce-2000-7000-8000-0000000000b2';
	const second = '019a3dce-2000-7000-8000-0000000000b3';
	const archiving = '019a3dce-2000-7000-8000-0000000000b4';
	const central = scriptedCentral({
		reply: (_call, index) =>
			index === 0
				? {
						kind: 'answer',
						body: {
							workspaces: [workspace(first, 'alpha'), workspace(archived, 'old', 'archived')],
							next: archived,
						},
					}
				: {
						kind: 'answer',
						body: {
							workspaces: [workspace(second, 'beta'), workspace(archiving, 'going', 'archiving')],
							next: null,
						},
					},
	});

	// Act
	await render(reviewState, interactive(central));
	await until('the workspaces are offered', () => offeredWorkspaces().length > 0);

	// Assert
	expect(offeredWorkspaces()).toEqual(['alpha', 'beta']);
	expect(central.sent.map(({ call, target }) => [call, target])).toEqual([
		['listOrganizationWorkspaces', organizationId],
		['listOrganizationWorkspaces', organizationId],
	]);
	expect(central.sent.map(({ body }) => [body['after'], body['limit']])).toEqual([
		[null, 100],
		[archived, 100],
	]);
	const operationIds = central.sent.map(({ body }) => body['operationId']);
	for (const operationId of operationIds) expect(operationId).toMatch(uuidV7Pattern);
	expect(new Set(operationIds).size).toBe(2);
	expect(central.linksOpened()).toBe(1);
	expect(central.linksClosed()).toBe(1);
	expect(button('device-approve').disabled).toBe(false);
});

it('sends the workspaces the person picked from the listed ones', async () => {
	// Arrange
	const picked = '019a3dce-2000-7000-8000-0000000000b1';
	const central = scriptedCentral({
		reply: () => ({
			kind: 'answer',
			body: {
				workspaces: [
					workspace(picked, 'alpha'),
					workspace('019a3dce-2000-7000-8000-0000000000b2', 'beta'),
				],
				next: null,
			},
		}),
	});
	const sentBodies: unknown[] = [];
	vi.stubGlobal(
		'fetch',
		async (_input: string, init: { readonly body: string }): Promise<Response> => {
			sentBodies.push(JSON.parse(init.body));
			return Response.json({
				enrollmentId: '019a3dce-2000-7000-8000-0000000000e1',
				label: 'build-mac',
				allowedWorkspaces: [picked],
			});
		},
	);
	await render(reviewState, interactive(central));
	await until('the workspaces are offered', () => offeredWorkspaces().length === 2);

	// Act
	await React.act(async (): Promise<void> => {
		document.querySelector<HTMLElement>(`[role="checkbox"]`)?.click();
	});
	await React.act(async (): Promise<void> => {
		button('device-approve').click();
	});
	await until('the approval is shown', () => pageText().includes('Machine approved'));

	// Assert
	expect(sentBodies).toEqual([{ userCode: 'ABCDEFGH', allowedWorkspaces: [picked] }]);
	expect(pageText()).toContain('Workspaces approved: 1');
});

it.each([
	[
		'the link does not open',
		{ linkOpens: false, reply: (): ScriptedReply => ({ kind: 'answer', body: null }) },
	],
	[
		'central refuses the call',
		{ reply: (): ScriptedReply => ({ kind: 'refuse', reason: { kind: 'notPermitted' } }) },
	],
	[
		'central is at fault',
		{ reply: (): ScriptedReply => ({ kind: 'refuse', reason: { kind: 'centralFault' } }) },
	],
	[
		'a page breaks the cursor chain',
		{
			reply: (): ScriptedReply => ({
				kind: 'answer',
				body: {
					workspaces: [workspace('019a3dce-2000-7000-8000-0000000000b1', 'alpha')],
					next: '019a3dce-2000-7000-8000-0000000000b9',
				},
			}),
		},
	],
] as const)(
	'shows the reload message, keeps Deny and holds Approve when %s',
	async (_case, script) => {
		// Arrange
		const central = scriptedCentral(script);

		// Act
		await render(reviewState, interactive(central));
		await until('the listing settles', () => pageText().includes(unavailableWords));

		// Assert
		expect(offeredWorkspaces()).toEqual([]);
		expect(button('device-approve').disabled).toBe(true);
		expect(button('device-deny').disabled).toBe(false);
		expect(central.sent.length).toBeLessThanOrEqual(1);
	},
);

it('shows each workspace description beside its name, keeping the label the name alone', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: () => ({
			kind: 'answer',
			body: {
				workspaces: [
					{
						workspaceId: '019a3dce-2000-7000-8000-0000000000b1',
						name: 'alpha',
						description: 'Release builds for the web client',
						state: 'active',
					},
					{
						workspaceId: '019a3dce-2000-7000-8000-0000000000b2',
						name: 'beta',
						description: '   ',
						state: 'active',
					},
				],
				next: null,
			},
		}),
	});

	// Act
	await render(reviewState, interactive(central));
	await until('the workspaces are offered', () => offeredWorkspaces().length === 2);

	// Assert
	expect(offeredWorkspaces()).toEqual(['alpha', 'beta']);
	expect(
		Array.from(
			document.querySelectorAll('fieldset [data-slot="field-description"]'),
			(description) => description.textContent,
		),
	).toEqual(['Release builds for the web client']);
});

it('lets the person approve with no workspaces when none is active', async () => {
	// Arrange
	const central = scriptedCentral({
		reply: () => ({
			kind: 'answer',
			body: {
				workspaces: [workspace('019a3dce-2000-7000-8000-0000000000b1', 'old', 'archived')],
				next: null,
			},
		}),
	});

	// Act
	await render(reviewState, interactive(central));
	await until('the listing settles', () =>
		pageText().includes('This organization has no active workspaces.'),
	);

	// Assert
	expect(button('device-approve').disabled).toBe(false);
});

it('retries a recovering approval with its saved selection and opens no link', async () => {
	// Arrange
	const central = scriptedCentral({ reply: () => ({ kind: 'answer', body: null }) });

	// Act
	await render(
		{
			kind: 'recovering',
			userCode: 'ABCDEFGH',
			machineLabel: 'build-mac',
			organizationName: 'research',
			allowedWorkspaces: [uuid7Schema.parse('019a3dce-2000-7000-8000-0000000000b1')],
		},
		interactive(central),
	);

	// Assert
	expect(pageText()).toContain('Retry approval with the original workspace selection.');
	expect(central.linksOpened()).toBe(0);
});

it('lists nothing in the server fallback, which shows the workspaces loading', async () => {
	// Act
	await render(reviewState, { kind: 'fallback' });

	// Assert
	expect(pageText()).toContain('Loading workspaces…');
	expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
	expect(button('device-approve').disabled).toBe(true);
});

it('when the decision needs a recent factor, a confirmed passkey resubmits the same decision', async () => {
	// Arrange: the factor prompt is Better Auth UI's, so it renders under the page's provider.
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
	const central = scriptedCentral({
		reply: () => ({ kind: 'answer', body: { workspaces: [], next: null } }),
	});
	const approvals: unknown[] = [];
	vi.stubGlobal(
		'fetch',
		async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
			const url = input instanceof Request ? input.url : String(input);
			if (!url.endsWith('/api/auth/machine-login/approve')) return Response.json(null);
			approvals.push(typeof init?.body === 'string' ? JSON.parse(init.body) : null);
			return approvals.length === 1
				? Response.json(
						{
							error: 'access_denied',
							reason: { kind: 'secondFactorRequired', withinSeconds: 900 },
						},
						{ status: 403 },
					)
				: Response.json({
						enrollmentId: '019a3dce-2000-7000-8000-0000000000e1',
						label: 'build-mac',
						allowedWorkspaces: [],
					});
		},
	);
	let passkeyConfirmations = 0;
	const mode: DeviceApprovalMode = {
		kind: 'interactive',
		personLink: central.ports,
		onSessionEnded: (): void => {},
		confirmPasskey: async (): Promise<boolean> => {
			passkeyConfirmations += 1;
			return true;
		},
	};
	await React.act(async (): Promise<void> => {
		root.render(
			React.createElement(
				AuthProvider,
				{
					authClient: createAuthClient({ plugins: [twoFactorClient(), passkeyClient()] }),
					queryClient: new QueryClient(),
					navigate: (): void => {},
					Link: (props: { readonly href: string; readonly children?: React.ReactNode }) =>
						React.createElement('a', { href: props.href }, props.children),
					plugins: [
						twoFactorPlugin({ allowPasswordless: true }),
						passkeyPlugin({ autoFill: false }),
					],
				},
				React.createElement(DeviceApproval, { state: reviewState, mode }),
			),
		);
	});
	await until('the listing settles', () =>
		pageText().includes('This organization has no active workspaces.'),
	);

	// Act
	await React.act(async (): Promise<void> => {
		button('device-approve').click();
	});
	await until('the factor is asked for', () =>
		Array.from(document.querySelectorAll('button')).some(
			(candidate) => candidate.textContent === 'Confirm with passkey',
		),
	);
	await React.act(async (): Promise<void> => {
		Array.from(document.querySelectorAll('button'))
			.find((candidate) => candidate.textContent === 'Confirm with passkey')
			?.click();
	});
	await until('the approval is shown', () => pageText().includes('Machine approved'));

	// Assert
	expect(passkeyConfirmations).toBe(1);
	expect(approvals).toEqual([
		{ userCode: 'ABCDEFGH', allowedWorkspaces: [] },
		{ userCode: 'ABCDEFGH', allowedWorkspaces: [] },
	]);
});
