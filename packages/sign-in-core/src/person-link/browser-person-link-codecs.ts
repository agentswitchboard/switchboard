import type {
	PersonLinkCallName,
	PersonLinkCallOutcome,
} from '#sign-in-core/person-link/person-link-calls';
import {
	decodeCorrelatedReply,
	encodeCallFrame,
	encodeSubscribeChangesFrame,
	incomingBrowserFrameSchema,
	type LiveTopic,
	type PersonLinkReplyFrame,
	type PersonLinkSocket,
	type CallCodec,
} from '#sign-in-core/person-link/person-link-core-frame';

// The outgoing call alone selects a codec, before anything reaches the socket.
export const browserCodecs: {
	readonly [Name in PersonLinkCallName]: () => Promise<CallCodec<Name>>;
} = {
	organizationTicketSigningKeys: async () =>
		(await import('#sign-in-core/person-link/organization-ticket-signing-keys-wire'))
			.organizationTicketSigningKeysCalls.organizationTicketSigningKeys,
	listOrganizationMachines: async () =>
		(await import('#sign-in-core/person-link/person-machine-wire')).personMachineCalls
			.listOrganizationMachines,
	setMachineWorkspaceAllowance: async () =>
		(await import('#sign-in-core/person-link/person-machine-wire')).personMachineCalls
			.setMachineWorkspaceAllowance,
	listOrganizationWorkspaces: async () =>
		(await import('#sign-in-core/person-link/organization-admin-wire')).organizationAdminCalls
			.listOrganizationWorkspaces,
	createOrganizationWorkspace: async () =>
		(await import('#sign-in-core/person-link/organization-admin-wire')).organizationAdminCalls
			.createOrganizationWorkspace,
	lookupOrganizationWorkspace: async () =>
		(await import('#sign-in-core/person-link/organization-admin-wire')).organizationAdminCalls
			.lookupOrganizationWorkspace,
	readOrganizationChangeRecords: async () =>
		(await import('#sign-in-core/person-link/organization-admin-wire')).organizationAdminCalls
			.readOrganizationChangeRecords,
	revokeOrganizationMachineEnrollment: async () =>
		(await import('#sign-in-core/person-link/organization-admin-wire')).organizationAdminCalls
			.revokeOrganizationMachineEnrollment,
	listApprovalLeases: async () =>
		(await import('#sign-in-core/person-link/approval-leases-wire')).approvalLeaseCalls
			.listApprovalLeases,
	grantApprovalLease: async () =>
		(await import('#sign-in-core/person-link/approval-leases-wire')).approvalLeaseCalls
			.grantApprovalLease,
	revokeApprovalLease: async () =>
		(await import('#sign-in-core/person-link/approval-leases-wire')).approvalLeaseCalls
			.revokeApprovalLease,
	listPersonApprovals: async () =>
		(await import('#sign-in-core/person-link/person-approval-wire')).personApprovalCalls
			.listPersonApprovals,
	readPersonApproval: async () =>
		(await import('#sign-in-core/person-link/person-approval-wire')).personApprovalCalls
			.readPersonApproval,
	decidePersonApproval: async () =>
		(await import('#sign-in-core/person-link/person-approval-wire')).personApprovalCalls
			.decidePersonApproval,
	workspaceMembership: async () =>
		(await import('#sign-in-core/person-link/workspace-membership-wire')).workspaceGovernanceCalls
			.workspaceMembership,
	workspaceJoinRequest: async () =>
		(await import('#sign-in-core/person-link/workspace-membership-wire')).workspaceGovernanceCalls
			.workspaceJoinRequest,
	personSessionApproval: async () => {
		const wire = await import('#sign-in-core/person-link/session-approvals-wire');
		return {
			body: wire.personSessionApprovalOpSchema,
			answer: wire.personSessionApprovalReplySchema,
		};
	},
	listWorkspaceThreads: async () =>
		(await import('#sign-in-core/person-link/workspace-boards-wire')).workspaceBoardsCalls
			.listWorkspaceThreads,
	listThreadPosts: async () =>
		(await import('#sign-in-core/person-link/workspace-boards-wire')).workspaceBoardsCalls
			.listThreadPosts,
	postToThread: async () =>
		(await import('#sign-in-core/person-link/workspace-boards-wire')).workspaceBoardsCalls
			.postToThread,
	fetchPersonInbox: async () =>
		(await import('#sign-in-core/person-link/workspace-boards-wire')).workspaceBoardsCalls
			.fetchPersonInbox,
	sendPersonDirectNudge: async () =>
		(await import('#sign-in-core/person-link/workspace-boards-wire')).workspaceBoardsCalls
			.sendPersonDirectNudge,
	// Only the approval operations: any other is refused here, before a frame is sent.
	mcpPerson: async () =>
		(await import('#sign-in-core/person-link/mcp-tool-approval-wire')).mcpToolApprovalCodec,
};

export type ScheduleLinkTimer = (delay: number, run: () => void) => () => void;
export const liveTopicsRequested: readonly LiveTopic[] = ['approvals', 'machines'];

interface PendingCall {
	readonly finish: (reply?: PersonLinkReplyFrame) => void;
}

/** Exactly one reader owns a connection, including its buffered events and unsolicited notices. */
export function routeBrowserFrames(input: {
	readonly socket: PersonLinkSocket;
	readonly organizationId: string;
	readonly after?: ScheduleLinkTimer | undefined;
	readonly isVisible: () => boolean;
	readonly onChange: (topics: readonly LiveTopic[]) => void;
	readonly onDrop: () => void;
	readonly onPong?: () => void;
}): {
	readonly ready: Promise<boolean>;
	readonly send: <Name extends PersonLinkCallName>(
		request: Parameters<typeof encodeCallFrame<Name>>[0],
		codec: CallCodec<Name>,
	) => Promise<PersonLinkCallOutcome<Name>>;
	readonly ping: () => void;
	readonly pause: () => void;
	readonly close: () => void;
} {
	const { socket, after } = input;
	const pending = new Map<string, PendingCall>();
	const expired = new Set<string>();
	const ready = Promise.withResolvers<boolean>();
	let awaitingSubscription = after !== undefined;
	let cancelSubscription: (() => void) | undefined;
	let cancelPing: (() => void) | undefined;
	let closed = false;
	let reading = false;
	function pause(): void {
		cancelPing?.();
		cancelPing = undefined;
	}
	function close(): void {
		if (closed) return;
		closed = true;
		cancelSubscription?.();
		pause();
		ready.resolve(false);
		for (const call of pending.values()) call.finish();
		pending.clear();
		expired.clear();
	}
	function drop(): void {
		if (closed) return;
		close();
		input.onDrop();
	}
	function ping(): void {
		if (closed || !after || cancelPing || !input.isVisible()) return;
		cancelPing = after(5000, drop);
		try {
			socket.send('ping');
		} catch {
			drop();
		}
	}
	function confirmAlive(): void {
		if (!cancelPing) return;
		pause();
		input.onPong?.();
	}
	function receive(text: string): void {
		if (text === 'pong') return confirmAlive();
		if (text === 'ping') {
			socket.send('pong');
			return confirmAlive();
		}
		const frame = incomingBrowserFrameSchema.parse(JSON.parse(text));
		switch (frame.kind) {
			case 'changesSubscribed':
				if (!awaitingSubscription) return drop();
				awaitingSubscription = false;
				cancelSubscription?.();
				ready.resolve(true);
				break;
			case 'centralChanged':
				// Start the notice read first so wake-up catch-up joins it.
				input.onChange(frame.topics);
				break;
			case 'centralCallReply': {
				const call = pending.get(frame.correlationId);
				if (!call) {
					if (expired.delete(frame.correlationId)) break;
					return drop();
				}
				pending.delete(frame.correlationId);
				call.finish(frame);
				// The call-specific decoder may have rejected the target or answer.
				if (closed) return;
				break;
			}
			default:
				return frame satisfies never;
		}
		confirmAlive();
	}
	async function readFrames(): Promise<void> {
		if (reading) return;
		reading = true;
		try {
			while (!closed && (after || pending.size)) {
				const event = await socket.next();
				if (closed) return;
				if (event.kind === 'closed') return drop();
				receive(event.text);
			}
		} catch {
			drop();
		} finally {
			reading = false;
		}
	}
	function send<Name extends PersonLinkCallName>(
		request: Parameters<typeof encodeCallFrame<Name>>[0],
		codec: CallCodec<Name>,
	): Promise<PersonLinkCallOutcome<Name>> {
		const { correlationId } = request;
		const result = Promise.withResolvers<PersonLinkCallOutcome<Name>>();
		if (closed || pending.has(correlationId) || expired.has(correlationId)) {
			drop();
			return Promise.resolve({ kind: 'reconnect', code: 1006 });
		}
		const timer = after?.(15000, () => {
			pending.delete(correlationId);
			expired.add(correlationId);
			result.resolve({ kind: 'reconnect', code: 1006 });
			ping();
		});
		pending.set(correlationId, {
			finish: (reply): void => {
				timer?.();
				if (!reply) {
					result.resolve({ kind: 'reconnect', code: 1006 });
					return;
				}
				const decoded = decodeCorrelatedReply(request, reply, codec);
				result.resolve(decoded);
				if (
					decoded.kind === 'protocol-violation' ||
					(decoded.kind === 'refused' && decoded.reason.kind === 'authorityLapsed')
				)
					drop();
			},
		});
		try {
			socket.send(encodeCallFrame(request, codec));
			void readFrames();
		} catch {
			drop();
		}
		return result.promise;
	}
	if (after) {
		cancelSubscription = after(15000, drop);
		try {
			socket.send(encodeSubscribeChangesFrame(liveTopicsRequested));
			void readFrames();
		} catch {
			drop();
		}
	} else ready.resolve(true);
	return { ready: ready.promise, send, ping, pause, close };
}
