import { describe, expect, it } from 'vitest';

import { createOrganizationAdminLink } from '#sign-in-core/pages/islands/organization-admin-calls';
import {
	organizationId,
	scriptedCentral,
	type ScriptedReply,
	type SentCall,
} from '#sign-in-core/pages/islands/organization-admin-test-harness';
import { createPersonLinkWorkspacePorts } from '#sign-in-core/pages/islands/person-link-workspace-ports';
import { createWorkspaceMembershipClient } from '#sign-in-core/person-link/workspace-membership-client';
import type {
	WorkspaceJoinRequestOp,
	WorkspaceMembershipRequest,
} from '#sign-in-core/person-link/workspace-membership-wire';

import { createPersonLinkStore } from './person-link-store';

const workspaceId = '019a3dce-2000-7000-8000-0000000000c1';
const personId = '019a3dce-2000-7000-8000-0000000000b3';

const listMembers: WorkspaceMembershipRequest = {
	operation: 'listMembers',
	workspaceId,
	after: null,
	limit: 100,
};
const listJoinRequests: WorkspaceJoinRequestOp = {
	operation: 'listWorkspaceJoinRequests',
	workspaceId,
	after: null,
	limit: 100,
};

/** The ports over a real person link to a scripted central. */
function portsOver(reply: (call: SentCall) => ScriptedReply): {
	readonly ports: ReturnType<typeof createPersonLinkWorkspacePorts>;
	readonly central: ReturnType<typeof scriptedCentral>;
} {
	const central = scriptedCentral({ reply });
	const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
	return { ports: createPersonLinkWorkspacePorts({ link }), central };
}

describe('createPersonLinkWorkspacePorts', () => {
	it("sends a membership request as `workspaceMembership` and answers central's reply", async (): Promise<void> => {
		// Arrange
		const page = { result: 'membersPage', members: [], next: null } as const;
		const { ports, central } = portsOver(() => ({ kind: 'answer', body: page }));

		// Act
		const outcome = await ports.membershipPort.send(listMembers);

		// Assert
		expect(outcome).toStrictEqual({ kind: 'answered', reply: page });
		expect(central.sent).toStrictEqual([
			{ link: 1, call: 'workspaceMembership', body: listMembers },
		]);
	});

	it("sends a join-request operation as `workspaceJoinRequest` and answers central's reply", async (): Promise<void> => {
		// Arrange
		const page = { result: 'workspaceRequestsPage', requests: [], next: null } as const;
		const { ports, central } = portsOver(() => ({ kind: 'answer', body: page }));

		// Act
		const outcome = await ports.joinRequestPort.send(listJoinRequests);

		// Assert
		expect(outcome).toStrictEqual({ kind: 'answered', reply: page });
		expect(central.sent).toStrictEqual([
			{ link: 1, call: 'workspaceJoinRequest', body: listJoinRequests },
		]);
	});

	it('passes a step-up refusal through untouched: the client owns the step-up', async (): Promise<void> => {
		// Arrange
		const refused = {
			result: 'refused',
			reason: { kind: 'secondFactorRequired', withinSeconds: 900 },
		} as const;
		const { ports, central } = portsOver(() => ({ kind: 'answer', body: refused }));

		// Act
		const outcome = await ports.membershipPort.send({
			operation: 'removeMember',
			operationId: '019a3dce-2000-7000-8000-0000000000d1',
			workspaceId,
			targetPersonId: personId,
		});

		// Assert: one send, no confirmation asked, no new link.
		expect(outcome).toStrictEqual({ kind: 'answered', reply: refused });
		expect(central.sent).toHaveLength(1);
		expect(central.linksOpened()).toBe(1);
	});

	it.each([
		['a link refusal', { kind: 'refuse', reason: { kind: 'notPermitted' } }],
		['a central fault', { kind: 'refuse', reason: { kind: 'centralFault' } }],
		['a closed link', { kind: 'close', code: 1006 }],
	] as const)(
		'answers %s as unavailable, safe to resend',
		async (_case, scripted): Promise<void> => {
			// Arrange
			const { ports } = portsOver(() => scripted);

			// Act
			const membership = await ports.membershipPort.send(listMembers);
			const joinRequest = await ports.joinRequestPort.send(listJoinRequests);

			// Assert
			expect(membership).toStrictEqual({ kind: 'unavailable' });
			expect(joinRequest).toStrictEqual({ kind: 'unavailable' });
		},
	);

	it('renews by dropping the link, so the next send rides a new one', async (): Promise<void> => {
		// Arrange
		const page = { result: 'membersPage', members: [], next: null } as const;
		const { ports, central } = portsOver(() => ({ kind: 'answer', body: page }));
		await ports.membershipPort.send(listMembers);

		// Act
		await ports.membershipPort.renewAfterSecondFactor();
		await ports.joinRequestPort.send(listJoinRequests);
		await ports.joinRequestPort.renewAfterSecondFactor();
		await ports.membershipPort.send(listMembers);

		// Assert
		expect(central.linksClosed).toStrictEqual([1, 2]);
		expect(central.sent.map((sent) => [sent.link, sent.call])).toStrictEqual([
			[1, 'workspaceMembership'],
			[2, 'workspaceJoinRequest'],
			[3, 'workspaceMembership'],
		]);
	});

	it('sends no retry on the renewed link when the change stopped being wanted while that link opened', async (): Promise<void> => {
		// Arrange: central asks for a step-up on link 1; link 2's opening is held.
		const refused = {
			result: 'refused',
			reason: { kind: 'secondFactorRequired', withinSeconds: 900 },
		} as const;
		const central = scriptedCentral({ reply: () => ({ kind: 'answer', body: refused }) });
		const secondLink = Promise.withResolvers<undefined>();
		let opensAsked = 0;
		const link = createOrganizationAdminLink({
			organizationId,
			ports: {
				...central.ports,
				openPersonLink: async (requested) => {
					opensAsked += 1;
					if (opensAsked === 2) await secondLink.promise;
					return central.ports.openPersonLink(requested);
				},
			},
		});
		const client = createWorkspaceMembershipClient(
			createPersonLinkWorkspacePorts({ link }).membershipPort,
		);
		let wanted = true;

		// Act: the step-up confirms, the link renews and the retry waits for link 2 to open; the
		// sheet closes meanwhile, and only then does link 2 open.
		const settled = client.removeMember(
			{
				operation: 'removeMember',
				operationId: '019a3dce-2000-7000-8000-0000000000d1',
				workspaceId,
				targetPersonId: personId,
			},
			async (): Promise<boolean> => true,
			(): boolean => wanted,
		);
		for (let turn = 0; turn < 1000 && opensAsked < 2; turn += 1) await Promise.resolve();
		expect(opensAsked).toBe(2);
		wanted = false;
		secondLink.resolve(undefined);

		// Assert: the client settles not-confirmed, and link 2 carried not one frame.
		await expect(settled).resolves.toStrictEqual({ kind: 'not-confirmed' });
		expect(central.linksOpened()).toBe(2);
		expect(central.linksClosed).toStrictEqual([1]);
		expect(central.sent.map((sent) => [sent.link, sent.call])).toStrictEqual([
			[1, 'workspaceMembership'],
		]);
	});

	it('lists no caller memberships, and asks central for none, when the page names no listing', async (): Promise<void> => {
		// Arrange
		const { ports, central } = portsOver(() => {
			throw new Error('Nothing should be sent');
		});

		// Act
		const listed = await ports.membershipPort.listCallerMemberships();

		// Assert
		expect(listed).toStrictEqual({
			kind: 'listed',
			entries: [],
			coveredRange: { afterExclusive: null, throughInclusive: null },
		});
		expect(central.sent).toStrictEqual([]);
		expect(central.linksOpened()).toBe(0);
	});

	it("lists the caller memberships the page's directory listing carried, sending nothing", async (): Promise<void> => {
		// Arrange
		const entries = [
			{ workspaceId, callerMembership: 'activeOperator' },
			{ workspaceId: '019a3dce-2000-7000-8000-0000000000c2', callerMembership: 'joinPending' },
		] as const;
		const central = scriptedCentral({
			reply: () => {
				throw new Error('Nothing should be sent');
			},
		});
		const link = createOrganizationAdminLink({ organizationId, ports: central.ports });
		const ports = createPersonLinkWorkspacePorts({
			link,
			readCallerMemberships: () => ({
				entries,
				coveredRange: { afterExclusive: null, throughInclusive: null },
			}),
		});

		// Act
		const listed = await ports.membershipPort.listCallerMemberships();

		// Assert
		expect(listed).toStrictEqual({
			kind: 'listed',
			entries,
			coveredRange: { afterExclusive: null, throughInclusive: null },
		});
		expect(central.sent).toStrictEqual([]);
		expect(central.linksOpened()).toBe(0);
	});
});

it('retains both concurrent workspace challenges while sharing one confirmation and renewal', async () => {
	const central = scriptedCentral({
		reply: ({ link, body }) => ({
			kind: 'answer',
			body:
				link === 1
					? { result: 'refused', reason: { kind: 'secondFactorRequired', withinSeconds: 900 } }
					: { result: 'removed', workspaceId, personId: body['targetPersonId'] },
		}),
	});
	const store = createPersonLinkStore({ organizationId, ports: central.ports });
	let confirmCalls = 0;
	const ports = createPersonLinkWorkspacePorts({
		link: store.link,
		store,
		confirmSecondFactor: async () => {
			confirmCalls += 1;
			return true;
		},
	});
	const client = createWorkspaceMembershipClient(ports.membershipPort);
	const first = {
		operation: 'removeMember',
		operationId: '019a3dce-2000-7000-8000-0000000000d1',
		workspaceId,
		targetPersonId: personId,
	} satisfies WorkspaceMembershipRequest;
	const second = {
		...first,
		targetPersonId: '019a3dce-2000-7000-8000-0000000000b4',
		operationId: '019a3dce-2000-7000-8000-0000000000d2',
	};
	// Both sendOnce replies must arrive before either caller consumes its challenge.
	const refused = Promise.withResolvers<void>();
	let waiting = 0;
	async function confirmTogether(): Promise<boolean> {
		if (++waiting === 2) refused.resolve();
		await refused.promise;
		return ports.confirmSecondFactor();
	}

	try {
		const outcomes = await Promise.all([
			client.removeMember(first, confirmTogether),
			client.removeMember(second, confirmTogether),
		]);
		const removed = { kind: 'answered', reply: { result: 'removed', workspaceId, personId } };
		expect(outcomes).toEqual([
			removed,
			{
				kind: 'answered',
				reply: { result: 'removed', workspaceId, personId: second.targetPersonId },
			},
		]);
		expect(confirmCalls).toBe(1);
		expect(central.linksClosed).toEqual([1]);
		expect(central.sent.map(({ link, body }) => [link, body])).toEqual([
			[1, first],
			[1, second],
			[2, first],
			[2, second],
		]);
	} finally {
		store.close();
	}
});
