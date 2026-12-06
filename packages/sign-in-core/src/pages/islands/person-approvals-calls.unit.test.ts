import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
	createOrganizationAdminLink,
	type OrganizationAdminLink,
	type PersonLinkConnection,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import {
	loadPersonApprovals,
	maxPersonApprovalPages,
	submitPersonApprovalDecision,
} from '#sign-in-core/pages/islands/person-approvals-calls';
import type {
	ApprovalDecideReply,
	PersonLinkSocketEvent,
	WireApprovalRequestView,
} from '#sign-in-core/person-link/person-link-calls';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const organizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1');
const requestIds = [
	'019a3dce-2000-7000-8000-0000000000d1',
	'019a3dce-2000-7000-8000-0000000000d2',
	'019a3dce-2000-7000-8000-0000000000d3',
] as const;
const operationId = '019a3dce-2000-7000-8000-0000000000e1';
const personId = '019a3dce-2000-7000-8000-0000000000f1';
const approvalWindow = { raisedAt: '2026-11-23T11:30:00Z', deadline: '2026-11-23T13:00:00.007Z' };

const sentFrameSchema = z.object({
	correlationId: z.string(),
	request: z.object({
		call: z.string(),
		envelope: z.object({ body: z.record(z.string(), z.unknown()) }),
	}),
});

interface SentCall {
	readonly call: string;
	readonly body: Readonly<Record<string, unknown>>;
}

/** What scripted central does with one call. */
type ScriptedReply =
	| { readonly kind: 'answer'; readonly body: unknown }
	| { readonly kind: 'refuse'; readonly reason: unknown }
	| { readonly kind: 'close' };

/**
 * The real admin link over scripted person-link sockets: every frame is encoded and decoded by the
 * real codec, and central's side answers each sent call from `answer`.
 */
function scriptedCentral(answer: (sent: SentCall) => ScriptedReply): {
	readonly link: OrganizationAdminLink;
	readonly calls: readonly SentCall[];
} {
	const calls: SentCall[] = [];
	let ids = 0x100;
	return {
		calls,
		link: createOrganizationAdminLink({
			organizationId,
			ports: {
				nextId: (): string => {
					ids += 1;
					return `019a3dce-2000-7000-8000-${ids.toString(16).padStart(12, '0')}`;
				},
				openPersonLink: async (): Promise<PersonLinkConnection> => {
					let open = true;
					const replies: PersonLinkSocketEvent[] = [];
					return {
						kind: 'open',
						isOpen: () => open,
						close: (): void => {
							open = false;
						},
						socket: {
							send: (text: string): void => {
								const frame = sentFrameSchema.parse(JSON.parse(text));
								const sent = { call: frame.request.call, body: frame.request.envelope.body };
								calls.push(sent);
								const scripted = answer(sent);
								if (scripted.kind === 'close') {
									open = false;
									replies.push({ kind: 'closed', code: 4104 });
									return;
								}
								replies.push({
									kind: 'text',
									text: JSON.stringify({
										kind: 'centralCallReply',
										correlationId: frame.correlationId,
										result:
											scripted.kind === 'answer'
												? {
														kind: 'answered',
														reply: {
															call: sent.call,
															envelope: { target: organizationId, body: scripted.body },
														},
													}
												: { kind: 'refused', reason: scripted.reason },
									}),
								});
							},
							next: async (): Promise<PersonLinkSocketEvent> =>
								replies.shift() ?? { kind: 'closed', code: 1006 },
						},
					};
				},
			},
		}),
	};
}

function summary(requestId: string): unknown {
	return {
		requestId,
		kind: 'unprovenCall',
		state: { kind: 'waiting' },
		raisedAt: approvalWindow.raisedAt,
		deadline: approvalWindow.deadline,
	};
}

function unprovenCallView(
	requestId: string,
): Extract<WireApprovalRequestView, { readonly kind: 'unprovenCall' }> {
	return {
		kind: 'unprovenCall',
		requestId,
		offer: {
			operation: {
				kind: 'startSession',
				agentProgram: 'claude',
				workingFolder: '/work/app',
				mode: 'review',
				workFolders: ['/work/app', '/work/lib'],
			},
		},
		state: { kind: 'waiting' },
		window: approvalWindow,
	};
}

describe('loadPersonApprovals', () => {
	it('follows the cursor to the last page, then reads each request and skips a notVisible one', async () => {
		// Arrange
		const central = scriptedCentral((sent) => {
			if (sent.call === 'listPersonApprovals')
				return sent.body['cursor'] === undefined
					? {
							kind: 'answer',
							body: {
								kind: 'page',
								items: [summary(requestIds[0]), summary(requestIds[1])],
								next: requestIds[1],
							},
						}
					: { kind: 'answer', body: { kind: 'page', items: [summary(requestIds[2])], next: null } };
			return sent.body['requestId'] === requestIds[1]
				? { kind: 'answer', body: { kind: 'notVisible' } }
				: {
						kind: 'answer',
						body: { kind: 'request', view: unprovenCallView(String(sent.body['requestId'])) },
					};
		});

		// Act
		const loaded = await loadPersonApprovals({ link: central.link, filter: 'all' });
		central.link.close();

		// Assert
		expect(loaded).toStrictEqual({
			kind: 'loaded',
			views: [unprovenCallView(requestIds[0]), unprovenCallView(requestIds[2])],
		});
		expect(central.calls).toStrictEqual([
			{ call: 'listPersonApprovals', body: { filter: 'all' } },
			{ call: 'listPersonApprovals', body: { filter: 'all', cursor: requestIds[1] } },
			{ call: 'readPersonApproval', body: { requestId: requestIds[0] } },
			{ call: 'readPersonApproval', body: { requestId: requestIds[1] } },
			{ call: 'readPersonApproval', body: { requestId: requestIds[2] } },
		]);
	});

	it(`stops listing after ${String(maxPersonApprovalPages)} pages when central keeps offering more`, async () => {
		// Arrange: every page names a fresh cursor.
		let pages = 0;
		const central = scriptedCentral((sent) => {
			if (sent.call !== 'listPersonApprovals')
				return { kind: 'answer', body: { kind: 'notVisible' } };
			pages += 1;
			return {
				kind: 'answer',
				body: {
					kind: 'page',
					items: [],
					next: `019a3dce-2000-7000-8000-${pages.toString(16).padStart(12, '0')}`,
				},
			};
		});

		// Act
		const loaded = await loadPersonApprovals({ link: central.link, filter: 'waiting' });
		central.link.close();

		// Assert
		expect(loaded).toStrictEqual({ kind: 'loaded', views: [] });
		expect(pages).toBe(maxPersonApprovalPages);
	});

	it.each<{ readonly name: string; readonly listing: ScriptedReply; readonly expected: unknown }>([
		{
			name: 'a notPermitted refusal',
			listing: { kind: 'refuse', reason: { kind: 'notPermitted' } },
			expected: { kind: 'not-permitted' },
		},
		{
			name: 'a centralFault refusal',
			listing: { kind: 'refuse', reason: { kind: 'centralFault' } },
			expected: { kind: 'unavailable' },
		},
		{ name: 'a closed link', listing: { kind: 'close' }, expected: { kind: 'unavailable' } },
		{
			name: 'a malformed page',
			listing: { kind: 'answer', body: { kind: 'page', items: [] } },
			expected: { kind: 'unavailable' },
		},
	])('ends the load at once on $name', async ({ listing, expected }) => {
		// Arrange
		const central = scriptedCentral(() => listing);

		// Act
		const loaded = await loadPersonApprovals({ link: central.link, filter: 'all' });
		central.link.close();

		// Assert
		expect(loaded).toStrictEqual(expected);
		expect(central.calls).toHaveLength(1);
	});

	it.each<{ readonly name: string; readonly read: ScriptedReply; readonly expected: unknown }>([
		{
			name: 'a notPermitted read',
			read: { kind: 'refuse', reason: { kind: 'notPermitted' } },
			expected: { kind: 'not-permitted' },
		},
		{
			name: 'a read naming another request',
			read: { kind: 'answer', body: { kind: 'request', view: unprovenCallView(requestIds[2]) } },
			expected: { kind: 'unavailable' },
		},
	])('fails the whole load on $name', async ({ read, expected }) => {
		// Arrange
		const central = scriptedCentral((sent) =>
			sent.call === 'listPersonApprovals'
				? {
						kind: 'answer',
						body: {
							kind: 'page',
							items: [summary(requestIds[0]), summary(requestIds[1])],
							next: null,
						},
					}
				: read,
		);

		// Act
		const loaded = await loadPersonApprovals({ link: central.link, filter: 'all' });
		central.link.close();

		// Assert: the second request is never read.
		expect(loaded).toStrictEqual(expected);
		expect(central.calls.map((sent) => sent.call)).toStrictEqual([
			'listPersonApprovals',
			'readPersonApproval',
		]);
	});
});

describe('submitPersonApprovalDecision', () => {
	it.each<ApprovalDecideReply>([
		{
			kind: 'savedDecision',
			decision: {
				by: { kind: 'person', personId },
				answer: { kind: 'unprovenCall', decision: 'allow' },
			},
		},
		{ kind: 'alreadyDecided', by: { kind: 'person', personId }, at: '2026-11-23T12:15:00.007Z' },
		{ kind: 'tooLate' },
		{
			kind: 'invalid',
			reason: { kind: 'invalidApprovalEnding', reason: { kind: 'bindingMismatch' } },
		},
		{ kind: 'notVisible' },
		{ kind: 'operationConflict' },
	])('sends one exact decision and returns central’s $kind reply as it is', async (decided) => {
		// Arrange
		const central = scriptedCentral(() => ({ kind: 'answer', body: decided }));

		// Act
		const outcome = await submitPersonApprovalDecision({
			link: central.link,
			requestId: requestIds[0],
			operationId,
			answer: { kind: 'unprovenCall', decision: 'allow' },
		});
		central.link.close();

		// Assert
		expect(outcome).toStrictEqual(decided);
		expect(central.calls).toStrictEqual([
			{
				call: 'decidePersonApproval',
				body: {
					requestId: requestIds[0],
					operationId,
					answer: { kind: 'unprovenCall', decision: 'allow' },
				},
			},
		]);
	});

	it.each<{ readonly name: string; readonly reply: ScriptedReply; readonly expected: unknown }>([
		{
			name: 'notPermitted',
			reply: { kind: 'refuse', reason: { kind: 'notPermitted' } },
			expected: { kind: 'not-permitted' },
		},
		{ name: 'a closed link', reply: { kind: 'close' }, expected: { kind: 'unavailable' } },
		{
			name: 'an authorityLapsed refusal',
			reply: { kind: 'refuse', reason: { kind: 'authorityLapsed', cause: 'revoked' } },
			expected: { kind: 'unavailable' },
		},
	])('reports $name without resending the decision', async ({ reply, expected }) => {
		// Arrange
		const central = scriptedCentral(() => reply);

		// Act
		const outcome = await submitPersonApprovalDecision({
			link: central.link,
			requestId: requestIds[0],
			operationId,
			answer: { kind: 'approval', optionId: 1 },
		});
		central.link.close();

		// Assert
		expect(outcome).toStrictEqual(expected);
		expect(central.calls).toHaveLength(1);
	});
});
