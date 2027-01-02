import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
	signOutFailureMessage,
	signedInNavigationStateSchema,
} from '#sign-in-core/contracts/sign-in-navigation';
import {
	openBrowserPersonLink,
	type BrowserPersonLinkPorts,
} from '#sign-in-core/pages/islands/browser-person-link';
import { createOrganizationAdminLink } from '#sign-in-core/pages/islands/organization-admin-calls';
import { personLinkReconnectCloseCode } from '#sign-in-core/person-link/person-link-calls';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

import { createSignedInQueryClient } from './person-link-query-factories';
import { createSignedInSession } from './signed-in-session';

/**
 * A page session's calls share one minted link (Lead, 29 Nov, decision 5a): both mints share one
 * 30-per-60-second bucket, so a page mints once, opens one socket, and correlates each call on it.
 * It mints again only when that socket is closed or refused.
 */

const organizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1');
const centralUrl = `ws://127.0.0.1:9/v1/organizations/${organizationId}/ws/web`;
const sentFrameSchema = z.strictObject({
	kind: z.literal('callCentral'),
	correlationId: z.string(),
	request: z.strictObject({
		call: z.string(),
		envelope: z.strictObject({ target: z.string(), body: z.record(z.string(), z.unknown()) }),
	}),
});

/** Central's side of one browser socket: it opens at once and answers each call on that socket. */
class AnsweringWebSocket extends EventTarget {
	static readonly constructed: AnsweringWebSocket[] = [];
	readyState = 0;
	readonly correlationIds: string[] = [];
	constructor(
		readonly url: string,
		readonly protocols: string[],
	) {
		super();
		AnsweringWebSocket.constructed.push(this);
		queueMicrotask((): void => {
			this.readyState = 1;
			this.dispatchEvent(new Event('open'));
		});
	}
	send(text: string): void {
		const parsed: unknown = JSON.parse(text);
		if (
			z
				.strictObject({
					kind: z.literal('subscribeChanges'),
					topics: z.tuple([z.literal('approvals'), z.literal('machines')]),
				})
				.safeParse(parsed).success
		) {
			this.dispatchEvent(
				new MessageEvent('message', {
					data: JSON.stringify({ kind: 'changesSubscribed', topics: ['approvals', 'machines'] }),
				}),
			);
			return;
		}
		const frame = sentFrameSchema.parse(parsed);
		this.correlationIds.push(frame.correlationId);
		queueMicrotask((): void => {
			this.dispatchEvent(
				new MessageEvent('message', {
					data: JSON.stringify({
						kind: 'centralCallReply',
						correlationId: frame.correlationId,
						result: {
							kind: 'answered',
							reply: {
								call: frame.request.call,
								envelope: {
									target: frame.request.envelope.target,
									body: { workspaces: [], next: null },
								},
							},
						},
					}),
				}),
			);
		});
	}
	close(): void {
		this.readyState = 3;
	}
	closeFromCentral(code: number): void {
		this.readyState = 3;
		this.dispatchEvent(new CloseEvent('close', { code }));
	}
}

function pageSession(): {
	readonly mints: unknown[];
	readonly link: ReturnType<typeof createOrganizationAdminLink>;
} {
	const mints: unknown[] = [];
	let tokens = 0;
	const ports: BrowserPersonLinkPorts = {
		fetch: async (input, init): Promise<Response> => {
			mints.push({ input, body: init.body });
			tokens += 1;
			return Response.json({ token: `token-${String(tokens)}`, url: centralUrl });
		},
		WebSocket: AnsweringWebSocket,
	};
	let ids = 0x100;
	const link = createOrganizationAdminLink({
		organizationId,
		ports: {
			openPersonLink: async (requested) =>
				openBrowserPersonLink({ organizationId: requested, ports }),
			nextId: (): string => {
				ids += 1;
				return `019a3dce-2000-7000-8000-000000000${ids.toString(16)}`;
			},
		},
	});
	return { mints, link };
}

const listCall = (operationId: string) =>
	({
		call: 'listOrganizationWorkspaces',
		body: { operationId, after: null, limit: 100 },
	}) as const;
const noSecondFactor = async (): Promise<boolean> => false;

afterEach(() => {
	AnsweringWebSocket.constructed.length = 0;
	vi.doUnmock('./agent-surface/agent-surface-sign-out');
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it('a page making several calls mints once, opens one socket and correlates every call on it', async (): Promise<void> => {
	// Arrange
	const { mints, link } = pageSession();

	// Act: three calls from one page session.
	const outcomes = [];
	for (const operationId of [
		'019a3dce-2000-7000-8000-000000000001',
		'019a3dce-2000-7000-8000-000000000002',
		'019a3dce-2000-7000-8000-000000000003',
	])
		outcomes.push(await link.call(listCall(operationId), noSecondFactor));
	link.close();

	// Assert
	expect(outcomes.map((outcome) => outcome.kind)).toEqual(['answered', 'answered', 'answered']);
	expect(mints).toHaveLength(1);
	expect(AnsweringWebSocket.constructed).toHaveLength(1);
	const correlationIds = AnsweringWebSocket.constructed[0]?.correlationIds ?? [];
	expect(correlationIds).toHaveLength(3);
	expect(new Set(correlationIds).size).toBe(3);
});

it('mints again only after central closes the shared socket, and then reuses the new one', async (): Promise<void> => {
	// Arrange
	const { mints, link } = pageSession();
	await link.call(listCall('019a3dce-2000-7000-8000-000000000001'), noSecondFactor);

	// Act: central ends the link (person authority changed), then the page calls twice more.
	AnsweringWebSocket.constructed[0]?.closeFromCentral(personLinkReconnectCloseCode);
	await link.call(listCall('019a3dce-2000-7000-8000-000000000002'), noSecondFactor);
	await link.call(listCall('019a3dce-2000-7000-8000-000000000003'), noSecondFactor);
	link.close();

	// Assert: one fresh mint (no recovery flag: the first link did open) and one new socket.
	expect(mints).toEqual([
		{ input: `/api/fleet/organizations/${organizationId}/ws/web-token`, body: '{}' },
		{ input: `/api/fleet/organizations/${organizationId}/ws/web-token`, body: '{}' },
	]);
	expect(AnsweringWebSocket.constructed.map((socket) => socket.correlationIds.length)).toEqual([
		1, 2,
	]);
	expect(AnsweringWebSocket.constructed.map((socket) => socket.protocols[1])).toEqual([
		'bearer.token-1',
		'bearer.token-2',
	]);
});

const departingPerson = '019a3dce-2000-7000-8000-0000000000f1';
const authOrigin = 'https://auth.example.invalid';
const proofTarget =
	authOrigin +
	'/api/auth/switchboard/end-session?end_session_proof=synthetic-proof&post_logout_redirect_uri=https%3A%2F%2Fapp.example.invalid%2Fsigned-out';
function splitOriginSession(
	endSessionUrl: string,
	split = true,
): {
	readonly session: ReturnType<typeof createSignedInSession>;
	readonly replaceDocument: ReturnType<typeof vi.fn>;
	readonly queryClient: ReturnType<typeof createSignedInQueryClient>;
	readonly request: ReturnType<typeof vi.fn>;
} {
	const queryClient = createSignedInQueryClient();
	queryClient.setQueryData(['private-session-data'], 'synthetic');
	const replaceDocument = vi.fn();
	const request = vi.fn(async () => Response.json({ endSessionUrl }));
	vi.stubGlobal('fetch', request);
	const choice = { organizationId, organizationName: 'Synthetic organization', role: 'owner' };
	const session = createSignedInSession({
		navigation: signedInNavigationStateSchema.parse({
			personId: departingPerson,
			page: '/approvals',
			activeOrganization: choice,
			choices: [choice],
			showOrganizationAdmin: true,
			destinations: ['/approvals', '/me'],
		}),
		ports: {
			openPersonLink: async () => ({ kind: 'not-opened' }),
			nextId: () => '019a3dce-2000-7000-8000-000000000001',
		},
		queryClient,
		replaceDocument,
		...(split ? { authOrigin } : {}),
		pathname: () => '/approvals',
	});
	return { session, replaceDocument, queryClient, request };
}

it.each(['/signed-out', proofTarget])(
	'accepts the verified split-origin sign-out target %s and clears the session before navigation',
	async (target) => {
		const { session, replaceDocument, queryClient, request } = splitOriginSession(target);
		try {
			await session.signOut();
			expect(request).toHaveBeenCalledExactlyOnceWith('/auth/sign-out', {
				method: 'POST',
				headers: { accept: 'application/json' },
				redirect: 'manual',
			});
			expect(replaceDocument).toHaveBeenCalledExactlyOnceWith(target);
			expect(session.store.isActive()).toBe(false);
			expect(queryClient.getQueryCache().getAll()).toEqual([]);
		} finally {
			session.store.close();
			queryClient.clear();
		}
	},
);

it.each([
	'//evil.example.invalid',
	'/\\evil.example.invalid',
	'/signed-out#frag',
	'/signed-out\u0000',
	'/signed out',
	'https://evil.example.invalid/api/auth/switchboard/end-session',
	authOrigin + '/wrong-path',
	'https://user:password@auth.example.invalid/api/auth/switchboard/end-session',
	authOrigin + '/api/auth/switchboard/end-session#frag',
])(
	'rejects untrusted split-origin sign-out target %s without destroying the active session',
	async (target) => {
		const { session, replaceDocument, queryClient } = splitOriginSession(target);
		try {
			await expect(session.signOut()).rejects.toThrow(signOutFailureMessage);
			expect(replaceDocument).not.toHaveBeenCalled();
			expect(session.store.isActive()).toBe(true);
			expect(queryClient.getQueryData(['private-session-data'])).toBe('synthetic');
		} finally {
			session.store.close();
			queryClient.clear();
		}
	},
);

it.each(['single', 'split', 'leave', 'memory-error', 'switch'])(
	'clears only the departing person before navigation (%s)',
	async (action) => {
		const keys = ['compose-draft', 'compose-recipient', 'agent-surface'].map(
			(kind) => 'switchboard:' + kind + ':v1:' + departingPerson + ':' + organizationId,
		);
		const other = keys.map((key) => key.replace(departingPerson, 'other'));
		const entries = new Map([...keys, ...other].map((key) => [key, 'private']));
		vi.stubGlobal('window', {
			localStorage: {
				get length() {
					return entries.size;
				},
				key: (index: number) => Array.from(entries.keys())[index] ?? null,
				getItem: (key: string) => entries.get(key) ?? null,
				setItem: (key: string, value: string) => entries.set(key, value),
				removeItem: (key: string) => entries.delete(key),
			},
		});
		vi.doMock('./agent-surface/agent-surface-sign-out', () => {
			throw new Error('late cleanup import');
		});
		const split = action === 'split';
		const { session, request, replaceDocument } = splitOriginSession(proofTarget, split);
		const clearPerson = vi.fn(() => {
			if (action === 'memory-error') throw new Error('memory unavailable');
		});
		session.rememberTasks({ clearPerson, read: vi.fn(), write: vi.fn() });
		const remaining: string[] = [];
		replaceDocument.mockImplementation(() => remaining.push(...entries.keys()));
		if (action === 'switch') session.switchOrganization();
		else if (action === 'leave' || action === 'memory-error') session.leave('/sign-in');
		else {
			if (!split) request.mockResolvedValue({ type: 'opaqueredirect' });
			await session.signOut();
			expect(request).toHaveBeenCalledExactlyOnceWith(
				split ? '/auth/sign-out' : '/api/auth/switchboard/sign-out',
				expect.objectContaining({ method: 'POST' }),
			);
		}
		expect(replaceDocument).toHaveBeenCalledExactlyOnceWith(
			action === 'switch' ? '/approvals' : split ? proofTarget : '/sign-in',
		);
		expect(clearPerson).toHaveBeenCalledExactlyOnceWith(departingPerson);
		expect(remaining).toEqual(action === 'switch' ? [...keys.slice(0, 2), ...other] : other);
		expect(session.store.isActive()).toBe(false);
	},
);
