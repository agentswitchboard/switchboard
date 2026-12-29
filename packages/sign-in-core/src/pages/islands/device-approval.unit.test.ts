// @vitest-environment jsdom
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

/** One `ListOrganizationWorkspaces` entry; the caller's membership never changes what is offered. */
function workspace(
	workspaceId: string,
	name: string,
	state: 'active' | 'archiving' | 'archived' = 'active',
	description = '',
): unknown {
	return {
		workspace: { workspaceId, name, description, state },
		callerMembership: 'notMember',
	};
}

function interactive(central: ScriptedCentral): DeviceApprovalMode {
	return { kind: 'interactive', personLink: central.ports, onSessionEnded: (): void => {} };
}

async function render(state: DeviceApprovalPageState, mode: DeviceApprovalMode): Promise<void> {
	await React.act(async (): Promise<void> => {
		root.render(React.createElement(DeviceApproval, { state, mode }));
	});
}

/** Lets the modules the island loads on demand finish loading. */
async function settleDynamicImports(): Promise<void> {
	await React.act(async (): Promise<void> => {
		await vi.dynamicImportSettled();
	});
}

/** Runs one act-wrapped microtask turn at a time; true once the condition holds. */
async function holdsWithinTurns(condition: () => boolean, turns = 200): Promise<boolean> {
	if (condition()) return true;
	if (turns === 0) return false;
	await React.act(async (): Promise<void> => {
		await Promise.resolve();
	});
	return holdsWithinTurns(condition, turns - 1);
}

/** Lets the island's imports settle and its chained replies run; settles a later import once more. */
async function until(description: string, condition: () => boolean): Promise<void> {
	if (condition()) return;
	await settleDynamicImports();
	if (await holdsWithinTurns(condition)) return;
	await settleDynamicImports();
	if (await holdsWithinTurns(condition)) return;
	throw new Error(`Never happened: ${description}`);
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
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	try {
		await React.act(async (): Promise<void> => {
			button('device-approve').click();
		});
		await until(
			'the approval is confirmed',
			() => button('device-approve').dataset.confirmState === 'confirmed',
		);
		expect(button('device-approve').textContent).toBe('Approved');
		const grid = document.querySelector('.approval-details-grid');
		React.act(() => {
			vi.advanceTimersByTime(399);
		});
		expect(document.querySelector('button[aria-expanded]')).toBeNull();
		expect(grid?.getAttribute('aria-hidden')).toBe('false');
		React.act(() => {
			vi.advanceTimersByTime(1);
		});
		const detailsToggle = document.querySelector('button[aria-expanded]');
		expect(detailsToggle?.getAttribute('aria-expanded')).toBe('false');
		expect(pageText()).not.toContain('Machine approved');
		React.act(() => {
			vi.advanceTimersByTime(300);
		});
		expect(pageText()).toContain('Machine approved');
	} finally {
		vi.useRealTimers();
	}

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
					workspace(
						'019a3dce-2000-7000-8000-0000000000b1',
						'alpha',
						'active',
						'Release builds for the web client',
					),
					workspace('019a3dce-2000-7000-8000-0000000000b2', 'beta', 'active', '   '),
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
	installStepUpBrowserPrimitives();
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
	await render(reviewState, mode);
	await until('the listing settles', () =>
		pageText().includes('This organization has no active workspaces.'),
	);

	// Act
	await React.act(async (): Promise<void> => {
		button('device-approve').click();
	});
	await React.act(async () => {
		await vi.dynamicImportSettled();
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

function installStepUpBrowserPrimitives(): void {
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
}

const cliReview = {
	kind: 'review',
	organizationId,
	organizationName: 'Research',
	userCode: 'ABCDEFGH',
	startedAtMs: 1893456000000,
	requestIp: '192.0.2.1',
	requestUserAgent: 'Test CLI',
	enrollment: 'enrolled',
	recentSecondFactor: false,
};

async function enterCliCode(replies: Response[]): Promise<string[]> {
	const calls: string[] = [];
	vi.stubGlobal('fetch', async (url: string, init: RequestInit): Promise<Response> => {
		if (typeof init.body !== 'string') throw new Error('Expected JSON request body');
		calls.push([init.method, url, init.body].join(' '));
		const reply = replies.shift();
		if (!reply) throw new Error('Unexpected device request');
		return reply;
	});
	const central = scriptedCentral({ reply: () => ({ kind: 'answer', body: null }) });
	await render(
		{ kind: 'enter', pending: [], canApproveMachines: false },
		{
			kind: 'interactive',
			personLink: central.ports,
			onSessionEnded: vi.fn(),
			confirmPasskey: async () => true,
		},
	);
	expect(calls).toEqual([]);
	expect(pageText()).not.toContain('Machine login requests');
	const input = document.getElementById('device-code-entry');
	if (!(input instanceof HTMLInputElement) || !input.form) throw new Error('Missing manual entry');
	input.value = 'ABCD-EFGH';
	await React.act(async () => {
		input.form?.requestSubmit();
	});
	expect(calls).toEqual(['POST /api/auth/cli-device/lookup {"userCode":"ABCD-EFGH"}']);
	return calls;
}

it('switches organization, repeats manual lookup, and retries approval only after confirmation', async () => {
	installStepUpBrowserPrimitives();
	const calls = await enterCliCode([
		Response.json({
			kind: 'wrong-organization',
			targetOrganizationId: organizationId,
			targetOrganizationName: 'Research',
			canSwitch: true,
			userCode: cliReview.userCode,
		}),
		Response.json({ id: organizationId }),
		Response.json(cliReview),
		Response.json(
			{ error: 'access_denied', reason: { kind: 'secondFactorRequired', withinSeconds: 900 } },
			{ status: 403 },
		),
		Response.json({ kind: 'approved', organizationName: 'Research', userCode: cliReview.userCode }),
	]);
	await React.act(async () => {
		button('cli-device-switch-org').click();
	});
	expect(pageText()).toContain('Test CLI');
	expect(pageText()).toContain('ABCD-EFGH');
	await React.act(async () => {
		button('cli-device-approve').click();
	});
	await React.act(async () => {
		await vi.dynamicImportSettled();
	});
	expect(calls).toHaveLength(4);
	expect(pageText()).toContain('Confirm to approve CLI sign-in for Research (ABCD-EFGH).');
	const confirmation = document.querySelector<HTMLElement>(
		'[data-device-page-state="confirm-again"]',
	);
	expect(confirmation?.dataset.sbView).toBe('device-approval');
	expect(confirmation?.firstElementChild?.id).toBe('step-up');
	await React.act(async () => {
		button('step-up-passkey').click();
	});
	await until('CLI approved', () => pageText().includes('CLI sign-in approved'));
	expect(document.querySelector('[data-device-page-state="cli-approved"] a')).toBeNull();
	expect(calls.slice(1)).toEqual([
		'POST /api/auth/organization/set-active ' + JSON.stringify({ organizationId }),
		'POST /api/auth/cli-device/lookup {"userCode":"ABCDEFGH"}',
		'POST /api/auth/cli-device/approve {"userCode":"ABCDEFGH"}',
		'POST /api/auth/cli-device/approve {"userCode":"ABCDEFGH"}',
	]);
});

it('shows enrolled-factor guidance and keeps denial available without enrollment', async () => {
	const calls = await enterCliCode([
		Response.json({ ...cliReview, enrollment: 'never-enrolled' }),
		Response.json({ kind: 'denied' }),
	]);
	expect(button('cli-device-approve').disabled).toBe(true);
	expect(document.querySelector('a')?.getAttribute('href')).toBe('/me');
	await React.act(async () => {
		button('cli-device-deny').click();
	});
	expect(pageText()).toContain('CLI sign-in denied');
	expect(calls[1]).toBe('POST /api/auth/cli-device/deny {"userCode":"ABCDEFGH"}');
});

function approvalRefusal(reason: Record<string, unknown>): Response {
	return Response.json({ error: 'access_denied', reason }, { status: 403 });
}

async function clickCliApproval(): Promise<void> {
	await React.act(async () => {
		button('cli-device-approve').click();
	});
	await React.act(async () => {
		await vi.dynamicImportSettled();
	});
}

async function confirmCliPasskey(): Promise<void> {
	await React.act(async () => {
		button('step-up-passkey').click();
	});
}

const factorRequired = { kind: 'secondFactorRequired', withinSeconds: 900 };

it('returns to a disabled approval and Security link if enrollment is lost during step-up', async () => {
	installStepUpBrowserPrimitives();
	const calls = await enterCliCode([
		Response.json(cliReview),
		approvalRefusal(factorRequired),
		approvalRefusal({ kind: 'secondFactorNotEnrolled' }),
	]);
	await clickCliApproval();
	await confirmCliPasskey();
	expect(calls).toHaveLength(3);
	expect(button('cli-device-approve').disabled).toBe(true);
	expect(button('cli-device-deny').disabled).toBe(false);
	expect(document.querySelector('a')?.getAttribute('href')).toBe('/me');
});

it('keeps a repeated step-up challenge actionable on retry', async () => {
	installStepUpBrowserPrimitives();
	const calls = await enterCliCode([
		Response.json(cliReview),
		approvalRefusal(factorRequired),
		approvalRefusal(factorRequired),
		Response.json({
			kind: 'approved',
			organizationName: cliReview.organizationName,
			userCode: cliReview.userCode,
		}),
	]);
	await clickCliApproval();
	await confirmCliPasskey();
	expect(button('step-up-passkey').disabled).toBe(false);
	await confirmCliPasskey();
	expect(calls).toHaveLength(4);
	expect(pageText()).toContain('CLI sign-in approved');
});

it.each([
	{
		reason: { kind: 'wrongOrganization', targetOrganizationId: organizationId },
		afterStepUp: false,
		message: 'Your active organization changed. Enter the code again to switch and review.',
	},
	{
		reason: { kind: 'notMember' },
		afterStepUp: true,
		message: 'This account cannot approve CLI sign-in for that organization.',
	},
])(
	'explains $reason.kind on approval and offers clean code entry',
	async ({ reason, afterStepUp, message }) => {
		installStepUpBrowserPrimitives();
		const calls = await enterCliCode([
			Response.json(cliReview),
			...(afterStepUp ? [approvalRefusal(factorRequired)] : []),
			approvalRefusal(reason),
		]);
		await clickCliApproval();
		if (afterStepUp) await confirmCliPasskey();
		expect(pageText()).toContain(message);
		const retry = Array.from(document.querySelectorAll('button')).find(
			(candidate) => candidate.textContent === 'Enter a different code',
		);
		if (!retry) throw new Error('Missing code entry action');
		await React.act(async () => {
			retry.click();
		});
		expect(document.querySelector<HTMLInputElement>('#device-code-entry')?.value).toBe('');
		expect(calls).toHaveLength(afterStepUp ? 3 : 2);
	},
);

function alreadyDecided(status: 403 | 409): Response {
	return Response.json(
		{ error: 'already_decided', reason: { kind: 'alreadyDecided' } },
		{ status },
	);
}

it.each([
	{ name: 'a 409 on lookup', action: null, replies: [alreadyDecided(409)] },
	{
		name: 'a 409 on approve',
		action: 'cli-device-approve',
		replies: [Response.json(cliReview), alreadyDecided(409)],
	},
	{
		name: 'a 409 on deny',
		action: 'cli-device-deny',
		replies: [Response.json(cliReview), alreadyDecided(409)],
	},
	{
		name: 'a refused approval',
		action: 'cli-device-approve',
		replies: [Response.json(cliReview), alreadyDecided(403)],
	},
])('says the code was already used after $name', async ({ action, replies }) => {
	const calls = await enterCliCode(replies);
	if (action !== null) {
		await React.act(async () => {
			button(action).click();
		});
	}
	expect(calls).toHaveLength(action === null ? 1 : 2);
	expect(pageText()).toContain('This code was already used');
	expect(pageText()).toContain(
		'It was approved or denied before. If your terminal is still waiting, run the command again for a new code.',
	);
	expect(pageText()).not.toContain("This code can't be used");
	const retry = Array.from(document.querySelectorAll('button')).find(
		(candidate) => candidate.textContent === 'Enter a different code',
	);
	if (!retry) throw new Error('Missing code entry action');
	await React.act(async () => {
		retry.click();
	});
	expect(document.querySelector<HTMLInputElement>('#device-code-entry')?.value).toBe('');
});

it('keeps the unusable-code words for an expired or unknown code', async () => {
	await enterCliCode([
		Response.json({ error: 'expired_token', reason: { kind: 'expired' } }, { status: 400 }),
	]);
	expect(pageText()).toContain("This code can't be used");
	expect(pageText()).toContain('Check the code or start sign-in again.');
	expect(pageText()).not.toContain('This code was already used');
});
