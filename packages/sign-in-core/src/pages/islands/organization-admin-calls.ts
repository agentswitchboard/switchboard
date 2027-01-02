import { hashKey } from '@tanstack/react-query';

import type { DirectoryKeyRange } from '#sign-in-core/pages/islands/workspace-members-view-model';
import {
	browserCodecs,
	routeBrowserFrames,
	type ScheduleLinkTimer,
} from '#sign-in-core/person-link/browser-person-link-codecs';
import {
	type AuditRecord,
	type LinkCallRefusal,
	type OrganizationWorkspace,
	type OrganizationWorkspaceListEntry,
	type PersonLinkCallAnswer,
	type PersonLinkCallBody,
	type PersonLinkCallName,
	type PersonLinkSocket,
} from '#sign-in-core/person-link/person-link-calls';
import type { LiveTopic } from '#sign-in-core/person-link/person-link-core-frame';
import type {
	WorkspaceJoinRequestPort,
	WorkspaceMembershipPort,
} from '#sign-in-core/person-link/workspace-membership-client';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

/** The person's link to central, or why none opened. */
export type PersonLinkConnection =
	| {
			readonly kind: 'open';
			readonly socket: PersonLinkSocket;
			/** Browser streams can receive notices and have independent call deadlines. */
			readonly after?: ScheduleLinkTimer;
			/** False once either side closed it: the next call opens a new link instead. */
			readonly isOpen: () => boolean;
			readonly onClose?: (listener: () => void) => void;
			readonly close: () => void;
	  }
	| { readonly kind: 'signed-out' }
	/** A browser WebSocket does not expose a refused upgrade's status. */
	| { readonly kind: 'not-opened' };

/** What a page needs to call central over the person link, injected so tests script central. */
export interface PersonLinkCallPorts {
	readonly lifecycle?: {
		readonly isVisible: () => boolean;
		readonly listen: (wake: () => void) => () => void;
		readonly after: ScheduleLinkTimer;
		readonly random: () => number;
	};
	readonly openPersonLink: (
		organizationId: OrganizationId,
		canDial?: () => boolean,
	) => Promise<PersonLinkConnection>;
	/** A fresh UUIDv7: each call's correlation ID and each operation ID a call body carries. */
	readonly nextId: () => string;
}

/** Everything the admin page reads from outside, injected so tests script central. */
export interface OrganizationAdminPorts extends PersonLinkCallPorts {
	/** Sign-in's own app-code or recovery-code confirmation; true once it was accepted. */
	readonly verifySecondFactor: (factor: SecondFactorCode) => Promise<boolean>;
	/** Sign-in's passkey confirmation, where the browser offers one; true once it was accepted. */
	readonly confirmPasskey?: () => Promise<boolean>;
	/** Optional best-effort read of the current viewer's person ID for audit-row labels. */
	readonly loadViewerPersonId?: () => Promise<string | undefined>;
	readonly reload: () => void;
	/** Migration 0028's workspace membership frame; absent, the page shows no membership. */
	readonly workspaceMembershipPort?: WorkspaceMembershipPort;
	/** Migration 0028's workspace join-request frame, for active Workspace Managers. */
	readonly workspaceJoinRequestPort?: WorkspaceJoinRequestPort;
}

export interface SecondFactorCode {
	readonly factor: 'app' | 'recovery';
	readonly code: string;
}

export interface OrganizationAdminCall<Name extends PersonLinkCallName> {
	readonly call: Name;
	readonly body: PersonLinkCallBody<Name>;
}

export type OrganizationAdminCallOutcome<Name extends PersonLinkCallName> =
	| { readonly kind: 'signed-out' }
	| { readonly kind: 'answered'; readonly answer: PersonLinkCallAnswer<Name> }
	/** Central refused the call itself. A centralFault can be retried with the same operation ID. */
	| { readonly kind: 'link-refused'; readonly reason: LinkCallRefusal }
	/** Central asked for a recent second factor the person declined or could not give. */
	| { readonly kind: 'not-confirmed' }
	/** No answer: the same request, with the same operation ID, is safe to repeat. */
	| { readonly kind: 'unavailable' };

/** Asks the person to confirm a second factor; true once sign-in accepted it. */
export type ConfirmSecondFactor = (actionLabel?: string) => Promise<boolean>;

/**
 * Reads share a connection. Writes and renewals run in order. No unanswered call is replayed.
 */
export interface OrganizationAdminLink {
	readonly connectionGeneration: () => number;
	readonly renewLinkForGeneration: (expectedGeneration: number) => Promise<void>;
	/**
	 * One call. On `secondFactorRequired` the person confirms; only after a confirmed step-up is a
	 * new link opened, whose person-link token carries the renewed factor, and the call retried
	 * once on it.
	 */
	readonly call: <Name extends PersonLinkCallName>(
		request: OrganizationAdminCall<Name>,
		confirmSecondFactor: ConfirmSecondFactor,
		shouldContinue?: () => boolean,
	) => Promise<OrganizationAdminCallOutcome<Name>>;
	/**
	 * One call, sent once, with no step-up of its own: for callers that own their step-up and
	 * operation-ID retention (0028's workspace membership and join-request clients). When
	 * `shouldContinue` says no, while the call waits its turn or for its link to open, nothing is
	 * sent and the call answers `not-confirmed`.
	 */
	readonly sendOnce: <Name extends PersonLinkCallName>(
		request: OrganizationAdminCall<Name>,
		shouldContinue?: () => boolean,
		onGeneration?: (generation: number) => void,
	) => Promise<OrganizationAdminCallOutcome<Name>>;
	/**
	 * After a confirmed step-up: drops the current link, in order after any call still on it, so the
	 * next send opens a new link whose person-link token carries the renewed factor.
	 */
	readonly renewLink: () => Promise<void>;
	/** Closes the current link; later calls answer `unavailable`. */
	readonly close: () => void;
}

export interface StepUpRequest {
	readonly onRedirect?: () => void;
	readonly returnTo?: string;
	readonly stepUpQuery?: {
		readonly acrValues: 'urn:switchboard:2fa:passkey';
		readonly fresh: true;
	};
	readonly generation: number;
	readonly actionLabel: string;
	readonly confirm: ConfirmSecondFactor;
	readonly request?: OrganizationAdminCall<PersonLinkCallName>;
}
export type OrganizationAdminTransport = OrganizationAdminLink & {
	readonly renewLinkAfterConfirmation: () => Promise<void>;
	readonly preconnect: () => void;
	readonly ping: () => void;
	readonly pause: () => void;
};
export type LinkState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'signed-out' | 'closed';

// Pagination, correlation and operation IDs do not change which list a refusal protects.
export function protectedResource({ body }: OrganizationAdminCall<PersonLinkCallName>): object {
	return Object.fromEntries(
		Object.entries(body).filter(
			([field, value]) =>
				value !== null &&
				['workspaceId', 'threadId', 'requestId', 'approvalId', 'filter', 'operation'].includes(
					field,
				),
		),
	);
}

function isParallelRead({ call, body }: OrganizationAdminCall<PersonLinkCallName>): boolean {
	const operation = 'operation' in body ? body.operation : undefined;
	switch (call) {
		case 'listPersonApprovals':
		case 'readPersonApproval':
		case 'listOrganizationMachines':
		case 'listOrganizationWorkspaces':
		case 'lookupOrganizationWorkspace':
		case 'readOrganizationChangeRecords':
		case 'listWorkspaceThreads':
		case 'listThreadPosts':
		case 'fetchPersonInbox':
			return true;
		case 'personSessionApproval':
			return operation === 'listMyMachineSessionApprovals' || operation === 'readSessionApproval';
		case 'mcpPerson':
			return (
				operation === 'listMcpToolApprovals' ||
				operation === 'readMcpToolApproval' ||
				operation === 'readMcpToolArguments'
			);
		case 'workspaceMembership':
			return operation === 'listMembers';
		case 'workspaceJoinRequest':
			return operation === 'listMyJoinRequests' || operation === 'listWorkspaceJoinRequests';
		case 'organizationTicketSigningKeys':
			return operation === 'list';
		case 'createOrganizationWorkspace':
		case 'decidePersonApproval':
		case 'postToThread':
		case 'revokeOrganizationMachineEnrollment':
		case 'sendPersonDirectNudge':
		case 'setMachineWorkspaceAllowance':
			return false;
		default:
			return call satisfies never;
	}
}

export function createOrganizationAdminLink(props: {
	readonly onCodecLoadError?: (call: PersonLinkCallName, error: unknown) => void;
	readonly onPong?: () => void;
	readonly onCentralChanged?: (topics: readonly LiveTopic[]) => void;
	readonly waitForVisibility?: () => Promise<void>;

	readonly onStateChange?: (state: LinkState) => void;
	readonly requestStepUp?: (request: StepUpRequest) => Promise<boolean>;
	readonly organizationId: OrganizationId;
	readonly ports: PersonLinkCallPorts;
}): OrganizationAdminTransport {
	type Link = Extract<PersonLinkConnection, { kind: 'open' }>;
	type Router = ReturnType<typeof routeBrowserFrames>;
	let connection: Link | null = null;
	let router: Router | null = null;
	let opening: Promise<Router | null> | undefined;
	let closed = false;
	let signedOut = false;
	let generation = 0;
	let mintEpoch = 0;
	let connectionMintEpoch = 0;
	let minFreshMintEpoch = 0;
	let openingForWrite = false;
	// An earlier read cannot restore a list after another call on it lost authority.
	const pendingReads = new Set<{ readonly resource: string; revoked: boolean }>();
	let writeQueue: Promise<unknown> = Promise.resolve();
	let renewal: Promise<void> = Promise.resolve();
	// Preserve request order through lazy codec loading (in particular the focused
	// approval comes first). A read releases this barrier at send, never at reply.
	let lastReadSent: Promise<void> = Promise.resolve();
	const reads = new Set<Promise<unknown>>();
	const visible = props.ports.lifecycle?.isVisible ?? (() => true);
	function serialize<TValue>(work: () => Promise<TValue>): Promise<TValue> {
		const result = writeQueue.then(work);
		writeQueue = result.catch(() => undefined);
		return result;
	}
	function dropLink(): void {
		const old = connection;
		connection = null;
		router?.close();
		router = null;
		old?.close();
		if (!closed) props.onStateChange?.('reconnecting');
	}
	function renewLinkForGeneration(expectedGeneration?: number): Promise<void> {
		return renewWhen(() => expectedGeneration === undefined || generation === expectedGeneration);
	}
	function renewLinkAfterConfirmation(): Promise<void> {
		// A keeper reconnect during the prompt may have a newer generation but an older token.
		const requiredMintEpoch = ++mintEpoch;
		minFreshMintEpoch = requiredMintEpoch;
		return renewWhen(() => connectionMintEpoch < requiredMintEpoch);
	}
	function renewWhen(shouldDrop: () => boolean): Promise<void> {
		const draining = [...reads];
		renewal = serialize(async (): Promise<void> => {
			await Promise.allSettled(draining);
			if (connection && shouldDrop()) dropLink();
		});
		return renewal;
	}
	function canDial(): boolean {
		return openingForWrite || visible();
	}
	async function openLink(): Promise<Router | null> {
		if (closed || !canDial()) return null;
		const attemptMintEpoch = mintEpoch;
		props.onStateChange?.('connecting');
		const opened = await props.ports
			.openPersonLink(props.organizationId, canDial)
			.catch(() => ({ kind: 'not-opened' }) as const);
		if (opened.kind !== 'open') {
			if (!closed) {
				signedOut = opened.kind === 'signed-out';
				closed = signedOut;
				props.onStateChange?.(signedOut ? 'signed-out' : 'idle');
			}
			return null;
		}
		if (closed || !canDial()) {
			opened.close();
			if (!closed) props.onStateChange?.('idle');
			return null;
		}
		if (attemptMintEpoch < minFreshMintEpoch) {
			opened.close();
			return openLink();
		}
		connectionMintEpoch = attemptMintEpoch;
		connection = opened;
		const onDrop = (): void => {
			if (connection === opened) dropLink();
		};
		const current = routeBrowserFrames({
			socket: opened.socket,
			organizationId: props.organizationId,
			after: opened.after,
			isVisible: visible,
			onChange: (topics) => props.onCentralChanged?.(topics),
			onPong: () => props.onPong?.(),
			onDrop,
		});
		if (connection !== opened) return null;
		router = current;
		const ready = await current.ready;
		if (!closed && attemptMintEpoch < minFreshMintEpoch) {
			if (connection === opened) dropLink();
			return openLink();
		}
		if (!ready || closed || connection !== opened) return null;
		generation++;
		props.onStateChange?.('open');
		return current;
	}
	function currentLink(allowHidden = false): Promise<Router | null> {
		if (opening) {
			if (allowHidden) openingForWrite = true;
			return opening;
		}
		if (connection && !connection.isOpen()) dropLink();
		if (router) return Promise.resolve(router);
		openingForWrite = allowHidden;
		opening = openLink().finally(() => {
			openingForWrite = false;
			opening = undefined;
		});
		return opening;
	}
	function sendOnce<Name extends PersonLinkCallName>(
		request: OrganizationAdminCall<Name>,
		shouldContinue?: () => boolean,
		onGeneration?: (generation: number) => void,
	): Promise<OrganizationAdminCallOutcome<Name>> {
		const read = isParallelRead(request);
		// A read waiting for visibility has no frame on the old link to drain.
		if (read && !closed && !visible() && props.waitForVisibility) {
			if (shouldContinue?.() === false) return Promise.resolve({ kind: 'not-confirmed' });
			return props.waitForVisibility().then(() => sendOnce(request, shouldContinue, onGeneration));
		}
		const previousSend = lastReadSent;
		const dispatched = read ? Promise.withResolvers<void>() : undefined;
		if (dispatched) lastReadSent = dispatched.promise;
		async function send(): Promise<OrganizationAdminCallOutcome<Name>> {
			if (closed) return signedOut ? { kind: 'signed-out' } : { kind: 'unavailable' };
			if (shouldContinue?.() === false) return { kind: 'not-confirmed' };
			if (closed || (read && !visible())) return { kind: 'unavailable' };
			const current = await currentLink(!read);
			if (!current || closed) return signedOut ? { kind: 'signed-out' } : { kind: 'unavailable' };
			let codec;
			try {
				codec = await browserCodecs[request.call]();
			} catch (error) {
				if (current === router && !closed && (!read || visible()))
					props.onCodecLoadError?.(request.call, error);
			}
			if (dispatched) await previousSend;
			if (!codec || current !== router || closed || (read && !visible()))
				return { kind: 'unavailable' };
			if (shouldContinue?.() === false) return { kind: 'not-confirmed' };
			onGeneration?.(generation);
			const guard = {
				resource: hashKey([request.call, protectedResource(request)]),
				revoked: false,
			};
			function markRefused(): void {
				for (const pending of pendingReads)
					if (pending.resource === guard.resource) pending.revoked = true;
			}
			const reply = current.send(
				{ ...request, correlationId: props.ports.nextId(), organizationId: props.organizationId },
				codec,
			);
			dispatched?.resolve();
			if (read) pendingReads.add(guard);
			const outcome = await reply;
			pendingReads.delete(guard);
			if (closed) return { kind: 'unavailable' };
			switch (outcome.kind) {
				case 'answered': {
					if ('result' in outcome.answer && outcome.answer.result === 'refused') {
						if (
							outcome.answer.reason.kind === 'secondFactorRequired' ||
							outcome.answer.reason.kind === 'notPermitted'
						)
							markRefused();
					} else if (guard.revoked) return { kind: 'unavailable' };
					return outcome;
				}
				case 'refused':
					if (outcome.reason.kind === 'notPermitted') markRefused();
					return { kind: 'link-refused', reason: outcome.reason };
				case 'reconnect':
				case 'protocol-violation':
					return { kind: 'unavailable' };
				default:
					return outcome satisfies never;
			}
		}
		if (!read) return serialize(send);
		const result = renewal.then(send);
		reads.add(result);
		const settled = (): void => {
			dispatched?.resolve();
			reads.delete(result);
		};
		void result.then(settled, settled);
		return result;
	}
	return {
		ping: () => router?.ping(),
		pause: () => router?.pause(),
		preconnect: (): void => {
			if (!closed && visible() && !connection) void currentLink();
		},
		connectionGeneration: () => generation,
		renewLinkForGeneration,
		renewLinkAfterConfirmation,
		call: async <Name extends PersonLinkCallName>(
			request: OrganizationAdminCall<Name>,
			confirmSecondFactor: ConfirmSecondFactor,
			shouldContinue?: () => boolean,
		): Promise<OrganizationAdminCallOutcome<Name>> => {
			let refusedGeneration = 0;
			const first = await sendOnce(request, shouldContinue, (value) => {
				refusedGeneration = value;
			});
			if (refusalKind(first) !== 'secondFactorRequired') return first;
			if (closed || shouldContinue?.() === false) return { kind: 'not-confirmed' };
			if (props.requestStepUp) {
				const confirmed = await props.requestStepUp({
					generation: refusedGeneration,
					actionLabel: request.call,
					confirm: confirmSecondFactor,
					request,
				});
				if (!confirmed) return { kind: 'not-confirmed' };
			} else {
				if (!(await confirmSecondFactor())) return { kind: 'not-confirmed' };
				await renewLinkAfterConfirmation();
			}
			return sendOnce(request, shouldContinue);
		},
		sendOnce,
		renewLink: (): Promise<void> => renewLinkForGeneration(),
		close: (): void => {
			if (closed) return;
			closed = true;
			dropLink();
			props.onStateChange?.('closed');
		},
	};
}

/**
 * The kind of refusal central answered the call itself with, if it did. Each call refuses with its
 * own closed set of kinds (0028's frames name many), so this is the kind as central spelled it.
 */
type RefusalKind = Extract<
	PersonLinkCallAnswer<PersonLinkCallName>,
	{ result: 'refused' }
>['reason']['kind'];
function refusalKind(
	outcome: OrganizationAdminCallOutcome<PersonLinkCallName>,
): RefusalKind | null {
	if (
		outcome.kind !== 'answered' ||
		!('result' in outcome.answer) ||
		outcome.answer.result !== 'refused'
	)
		return null;
	return outcome.answer.reason.kind;
}

/** Why central did not do it, in its own words: an answered refusal or a link refusal. */
function refusedReason(
	outcome: OrganizationAdminCallOutcome<PersonLinkCallName>,
): RefusalKind | LinkCallRefusal['kind'] | null {
	if (outcome.kind === 'link-refused') return outcome.reason.kind;
	return refusalKind(outcome);
}

export type OrganizationAdminOverview =
	| {
			readonly kind: 'loaded';
			/** Central's change records; always empty when `auditAccess` is `restricted`. */
			readonly records: readonly AuditRecord[];
			/**
			 * `restricted` when central refused the change records `notPermitted` (the caller lacks
			 * `organization:readAudit`): there may be records, the caller just cannot read them.
			 */
			readonly auditAccess: 'available' | 'restricted';
			/** Every workspace central lists for the caller, from paginated `listOrganizationWorkspaces`. */
			readonly workspaces: readonly OrganizationWorkspace[];
			/** The same listing's entries, each with the caller's own membership of its workspace. */
			readonly workspaceEntries: readonly OrganizationWorkspaceListEntry[];
			readonly nextWorkspacesCursor: string | null;
			readonly workspacesCoveredRange: DirectoryKeyRange;
	  }
	| { readonly kind: 'refused'; readonly reason: RefusalKind | LinkCallRefusal['kind'] }
	| { readonly kind: 'unavailable' };
type LoadedOrganizationAdminOverview = Extract<
	OrganizationAdminOverview,
	{ readonly kind: 'loaded' }
>;

const workspaceListingPageLimit = 100;
/** Defensive upper bound on paginated `listOrganizationWorkspaces` calls per overview load. */
export const maxWorkspaceDirectoryPages = 100;

interface OverviewFailureObserver {
	readonly onFailure?: (
		failure: Exclude<
			OrganizationAdminCallOutcome<'listOrganizationWorkspaces'>,
			{ kind: 'answered' }
		>,
	) => void;
}
type ListedWorkspacesPageResult =
	| {
			readonly kind: 'listed';
			readonly entries: readonly OrganizationWorkspaceListEntry[];
			readonly nextCursor: string | null;
			readonly coveredRange: DirectoryKeyRange;
	  }
	| { readonly kind: 'refused'; readonly reason: RefusalKind | LinkCallRefusal['kind'] }
	| { readonly kind: 'unavailable' };

export async function readWorkspacesPage(
	props: OverviewFailureObserver & {
		readonly link: OrganizationAdminLink;
		readonly confirmSecondFactor: ConfirmSecondFactor;
		readonly nextId: () => string;
		readonly after?: string | null;
	},
): Promise<ListedWorkspacesPageResult> {
	const after = props.after ?? null;
	const page = await props.link.call(
		{
			call: 'listOrganizationWorkspaces',
			body: { operationId: props.nextId(), after, limit: workspaceListingPageLimit },
		},
		props.confirmSecondFactor,
	);
	if (page.kind !== 'answered') props.onFailure?.(page);
	if (page.kind === 'link-refused') return { kind: 'refused', reason: page.reason.kind };
	if (page.kind !== 'answered') return { kind: 'unavailable' };
	let previous: string | null = after;
	for (const { workspace } of page.answer.workspaces) {
		if (previous !== null && workspace.workspaceId <= previous) return { kind: 'unavailable' };
		previous = workspace.workspaceId;
	}
	const next = page.answer.next;
	if (next !== null && (next !== previous || next === after)) return { kind: 'unavailable' };
	return {
		kind: 'listed',
		entries: page.answer.workspaces,
		nextCursor: next,
		coveredRange: { afterExclusive: after, throughInclusive: next },
	};
}

/** Complete choices for the composer and Boards; Manage reads only its visible page. */
export async function listWorkspacesDirectory(
	props: Parameters<typeof readWorkspacesPage>[0],
): Promise<ListedWorkspacesPageResult> {
	const entries: OrganizationWorkspaceListEntry[] = [];
	const seenCursors = new Set<string>();
	let after: string | null = null;
	for (let count = 0; count < maxWorkspaceDirectoryPages; count += 1) {
		const page = await readWorkspacesPage({ ...props, after });
		if (page.kind !== 'listed') return page;
		entries.push(...page.entries);
		if (page.nextCursor === null)
			return {
				...page,
				entries,
				coveredRange: { afterExclusive: null, throughInclusive: null },
			};
		if (seenCursors.has(page.nextCursor)) return { kind: 'unavailable' };
		seenCursors.add(page.nextCursor);
		after = page.nextCursor;
	}
	return { kind: 'unavailable' };
}

type ChangeRecordsRead =
	| { readonly kind: 'records'; readonly records: readonly AuditRecord[] }
	/** The caller may not read change records; the overview goes on without them. */
	| { readonly kind: 'restricted' }
	| { readonly kind: 'refused'; readonly reason: RefusalKind | LinkCallRefusal['kind'] }
	| { readonly kind: 'unavailable' };

/**
 * The latest change records (up to 100). Central answering `notPermitted` itself means only that
 * the caller lacks `organization:readAudit` (an Org Member): access is restricted, and the
 * overview goes on. A refusal by the link itself still ends it.
 */
async function readChangeRecords(
	props: OverviewFailureObserver & {
		readonly link: OrganizationAdminLink;
		readonly confirmSecondFactor: ConfirmSecondFactor;
	},
): Promise<ChangeRecordsRead> {
	const read = await props.link.call(
		{ call: 'readOrganizationChangeRecords', body: { after: null, limit: 100 } },
		props.confirmSecondFactor,
	);
	// Central's one answered refusal of this call is `notPermitted` (`personLinkCalls`).
	if (read.kind === 'answered' && read.answer.result === 'refused') return { kind: 'restricted' };
	if (read.kind !== 'answered') props.onFailure?.(read);
	const reason = refusedReason(read);
	if (reason !== null) return { kind: 'refused', reason };
	if (read.kind !== 'answered' || read.answer.result !== 'records') return { kind: 'unavailable' };
	return { kind: 'records', records: read.answer.records };
}

/**
 * The organization's latest change records (up to 100, none for a caller who may not read them)
 * and its complete paginated workspace list via `listOrganizationWorkspaces`. Any other refusal or
 * broken link ends the overview immediately so no per-page re-mint loop can run.
 */
export async function loadOrganizationAdminOverview(
	props: OverviewFailureObserver & {
		readonly link: OrganizationAdminLink;
		readonly confirmSecondFactor: ConfirmSecondFactor;
		readonly nextId: () => string;
	},
): Promise<OrganizationAdminOverview> {
	const read = await readChangeRecords(props);
	if (read.kind === 'refused' || read.kind === 'unavailable') return read;
	const listed = await readWorkspacesPage(props);
	if (listed.kind !== 'listed') return listed;
	const audit: Pick<LoadedOrganizationAdminOverview, 'records' | 'auditAccess'> =
		read.kind === 'records'
			? { records: read.records, auditAccess: 'available' }
			: { records: [], auditAccess: 'restricted' };
	return {
		kind: 'loaded',
		...audit,
		workspaces: listed.entries.map((entry) => entry.workspace),
		workspaceEntries: listed.entries,
		nextWorkspacesCursor: listed.nextCursor,
		workspacesCoveredRange: listed.coveredRange,
	};
}

export type RevokeMachineEnrollmentOutcome =
	| { readonly kind: 'revoked' }
	/** No enrollment with that ID in this organization. */
	| { readonly kind: 'not-found' }
	| { readonly kind: 'already-ended' }
	| { readonly kind: 'refused'; readonly reason: RefusalKind | LinkCallRefusal['kind'] }
	| { readonly kind: 'not-confirmed' }
	/** No answer: the same revoke, with the same operation ID, is safe to repeat. */
	| { readonly kind: 'unavailable' };

/**
 * One revoke. On `secondFactorRequired` the link confirms and retries once on a new link, as for
 * a create; a second `secondFactorRequired` is reported as a refusal.
 */
export async function revokeOrganizationMachineEnrollment(props: {
	readonly link: OrganizationAdminLink;
	readonly confirmSecondFactor: ConfirmSecondFactor;
	readonly body: PersonLinkCallBody<'revokeOrganizationMachineEnrollment'>;
}): Promise<RevokeMachineEnrollmentOutcome> {
	const revoked = await props.link.call(
		{ call: 'revokeOrganizationMachineEnrollment', body: props.body },
		props.confirmSecondFactor,
	);
	switch (revoked.kind) {
		case 'signed-out':
			return { kind: 'unavailable' };
		case 'not-confirmed':
		case 'unavailable':
			return revoked;
		case 'link-refused':
			return { kind: 'refused', reason: revoked.reason.kind };
		case 'answered':
			break;
		default:
			return revoked satisfies never;
	}
	switch (revoked.answer.result) {
		case 'revoked':
			return { kind: 'revoked' };
		case 'notFound':
			return { kind: 'not-found' };
		case 'alreadyEnded':
			return { kind: 'already-ended' };
		case 'refused':
			return { kind: 'refused', reason: revoked.answer.reason.kind };
		default:
			return revoked.answer satisfies never;
	}
}

export type CreateWorkspaceOutcome =
	/** Created now, or by an earlier send of this operation (one lookup found it by name). */
	| { readonly kind: 'created' }
	/**
	 * Another workspace has the name (one lookup found nothing at this operation, or another name
	 * there): the next create needs a fresh operation ID.
	 */
	| { readonly kind: 'name-in-use' }
	/**
	 * Central answered `nameInUse`, and the lookup that tells an earlier send of this operation
	 * apart got no answer: the same create, with the same operation ID, is safe to repeat.
	 */
	| { readonly kind: 'name-in-use-unconfirmed' }
	/** This operation ID was used for a different workspace: the next create needs a fresh one. */
	| { readonly kind: 'conflict' }
	| { readonly kind: 'refused'; readonly reason: RefusalKind | LinkCallRefusal['kind'] }
	| { readonly kind: 'not-confirmed' }
	/** No answer: the same create, with the same operation ID, is safe to repeat. */
	| { readonly kind: 'unavailable' };

/**
 * A create, plus the one lookup a `nameInUse` answer allows: a workspace at
 * `workspaceId = operationId` under the same name was created by an earlier send of it.
 */
export async function createOrganizationWorkspace(props: {
	readonly link: OrganizationAdminLink;
	readonly confirmSecondFactor: ConfirmSecondFactor;
	readonly body: PersonLinkCallBody<'createOrganizationWorkspace'>;
}): Promise<CreateWorkspaceOutcome> {
	const created = await props.link.call(
		{ call: 'createOrganizationWorkspace', body: props.body },
		props.confirmSecondFactor,
	);
	switch (created.kind) {
		case 'signed-out':
			return { kind: 'unavailable' };
		case 'not-confirmed':
		case 'unavailable':
			return created;
		case 'link-refused':
			return { kind: 'refused', reason: created.reason.kind };
		case 'answered':
			break;
		default:
			return created satisfies never;
	}
	if (created.answer.result === 'created') return { kind: 'created' };
	switch (created.answer.reason.kind) {
		case 'nameInUse':
			break;
		case 'conflict':
			return { kind: 'conflict' };
		case 'notPermitted':
		case 'secondFactorRequired':
			return { kind: 'refused', reason: created.answer.reason.kind };
		default:
			return created.answer.reason satisfies never;
	}
	const own = await props.link.call(
		{ call: 'lookupOrganizationWorkspace', body: { workspaceId: props.body.operationId } },
		props.confirmSecondFactor,
	);
	// Only a lookup central answered settles it; anything else leaves the earlier send open.
	if (own.kind !== 'answered') return { kind: 'name-in-use-unconfirmed' };
	switch (own.answer.result) {
		case 'found':
			return own.answer.workspace.name === props.body.name
				? { kind: 'created' }
				: { kind: 'name-in-use' };
		case 'absent':
			return { kind: 'name-in-use' };
		case 'refused':
			return { kind: 'name-in-use-unconfirmed' };
		default:
			return own.answer satisfies never;
	}
}
