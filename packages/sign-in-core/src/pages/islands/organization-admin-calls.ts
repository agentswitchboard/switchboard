import {
	callPersonLink,
	type AuditRecord,
	type LinkCallRefusal,
	type OrganizationWorkspace,
	type PersonLinkCallAnswer,
	type PersonLinkCallBody,
	type PersonLinkCallName,
	type PersonLinkCallOutcome,
	type PersonLinkSocket,
} from '#sign-in-core/person-link/person-link-calls';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

/** The person's link to central, or why none opened. */
export type PersonLinkConnection =
	| {
			readonly kind: 'open';
			readonly socket: PersonLinkSocket;
			/** False once either side closed it: the next call opens a new link instead. */
			readonly isOpen: () => boolean;
			readonly close: () => void;
	  }
	/** A browser WebSocket does not expose a refused upgrade's status: refused and unreachable are one. */
	| { readonly kind: 'not-opened' };

/** What a page needs to call central over the person link, injected so tests script central. */
export interface PersonLinkCallPorts {
	readonly openPersonLink: (organizationId: OrganizationId) => Promise<PersonLinkConnection>;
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
	| { readonly kind: 'answered'; readonly answer: PersonLinkCallAnswer<Name> }
	/** Central refused the call itself, for a reason a retry does not change. */
	| { readonly kind: 'link-refused'; readonly reason: LinkCallRefusal }
	/** Central asked for a recent second factor the person declined or could not give. */
	| { readonly kind: 'not-confirmed' }
	/** No answer: the same request, with the same operation ID, is safe to repeat. */
	| { readonly kind: 'unavailable' };

/** Asks the person to confirm a second factor; true once sign-in accepted it. */
export type ConfirmSecondFactor = () => Promise<boolean>;

/**
 * The page's calls to central over one person link at a time. Central answers a link's calls in
 * order, so calls queue here and never overlap on a socket. A link that closed, or whose reply
 * broke the protocol, is dropped and the next call opens a new one; a call that got no answer is
 * never resent on its own.
 */
export interface OrganizationAdminLink {
	/**
	 * One call. On `secondFactorRequired` the person confirms; only after a confirmed step-up is a
	 * new link opened, whose person-link token carries the renewed factor, and the call retried
	 * once on it.
	 */
	readonly call: <Name extends PersonLinkCallName>(
		request: OrganizationAdminCall<Name>,
		confirmSecondFactor: ConfirmSecondFactor,
	) => Promise<OrganizationAdminCallOutcome<Name>>;
	/** Closes the current link; later calls answer `unavailable`. */
	readonly close: () => void;
}

export function createOrganizationAdminLink(props: {
	readonly organizationId: OrganizationId;
	readonly ports: PersonLinkCallPorts;
}): OrganizationAdminLink {
	let connection: Extract<PersonLinkConnection, { readonly kind: 'open' }> | null = null;
	let closed = false;
	let queueTail: Promise<unknown> = Promise.resolve();
	function inOrder<TValue>(work: () => Promise<TValue>): Promise<TValue> {
		const result = queueTail.then(work);
		queueTail = result.catch((): void => {});
		return result;
	}
	function dropLink(): void {
		connection?.close();
		connection = null;
	}
	async function currentLink(): Promise<PersonLinkSocket | null> {
		if (connection !== null && !connection.isOpen()) dropLink();
		if (connection === null) {
			const opened = await props.ports.openPersonLink(props.organizationId);
			if (opened.kind === 'not-opened') return null;
			if (closed) {
				opened.close();
				return null;
			}
			connection = opened;
		}
		return connection.socket;
	}
	function sendOnce<Name extends PersonLinkCallName>(
		request: OrganizationAdminCall<Name>,
	): Promise<OrganizationAdminCallOutcome<Name>> {
		return inOrder(async (): Promise<OrganizationAdminCallOutcome<Name>> => {
			if (closed) return { kind: 'unavailable' };
			const socket = await currentLink();
			if (socket === null) return { kind: 'unavailable' };
			let outcome: PersonLinkCallOutcome<Name>;
			try {
				outcome = await callPersonLink({
					socket,
					call: request.call,
					correlationId: props.ports.nextId(),
					organizationId: props.organizationId,
					body: request.body,
				});
			} catch {
				dropLink();
				return { kind: 'unavailable' };
			}
			switch (outcome.kind) {
				case 'answered':
					return { kind: 'answered', answer: outcome.answer };
				case 'refused':
					// Only a lapsed authority ends the link; central closes it after saying so.
					if (outcome.reason.kind === 'authorityLapsed') dropLink();
					return outcome.reason.kind === 'centralFault'
						? { kind: 'unavailable' }
						: { kind: 'link-refused', reason: outcome.reason };
				case 'reconnect':
				case 'protocol-violation':
					dropLink();
					return { kind: 'unavailable' };
				default:
					return outcome satisfies never;
			}
		});
	}
	return {
		call: async <Name extends PersonLinkCallName>(
			request: OrganizationAdminCall<Name>,
			confirmSecondFactor: ConfirmSecondFactor,
		): Promise<OrganizationAdminCallOutcome<Name>> => {
			const first = await sendOnce(request);
			if (refusalKind(first) !== 'secondFactorRequired') return first;
			if (!(await confirmSecondFactor())) return { kind: 'not-confirmed' };
			// The person-link token carries the factor captured when the link opened.
			await inOrder(async (): Promise<void> => dropLink());
			return sendOnce(request);
		},
		close: (): void => {
			closed = true;
			dropLink();
		},
	};
}

/** The kind of refusal central answered the call itself with, if it did. */
function refusalKind(
	outcome: OrganizationAdminCallOutcome<PersonLinkCallName>,
): 'notPermitted' | 'secondFactorRequired' | 'nameInUse' | 'conflict' | null {
	if (
		outcome.kind !== 'answered' ||
		!('result' in outcome.answer) ||
		outcome.answer.result !== 'refused'
	)
		return null;
	return outcome.answer.reason.kind;
}

/** Why central did not do it, in its own words: an answered refusal or a link refusal. */
function refusedReason(outcome: OrganizationAdminCallOutcome<PersonLinkCallName>): string | null {
	if (outcome.kind === 'link-refused') return outcome.reason.kind;
	return refusalKind(outcome);
}

export type OrganizationAdminOverview =
	| {
			readonly kind: 'loaded';
			readonly records: readonly AuditRecord[];
			/** Every workspace in the organization from paginated `listOrganizationWorkspaces`. */
			readonly workspaces: readonly OrganizationWorkspace[];
	  }
	| { readonly kind: 'refused'; readonly reason: string }
	| { readonly kind: 'unavailable' };

const workspaceListingPageLimit = 100;
/** Defensive upper bound on paginated `listOrganizationWorkspaces` calls per overview load. */
export const maxWorkspaceListingPages = 100;

type ListedWorkspacesPageResult =
	| { readonly kind: 'listed'; readonly workspaces: readonly OrganizationWorkspace[] }
	| { readonly kind: 'refused'; readonly reason: string }
	| { readonly kind: 'unavailable' };

async function listWorkspacePages(props: {
	readonly link: OrganizationAdminLink;
	readonly confirmSecondFactor: ConfirmSecondFactor;
	readonly nextId: () => string;
}): Promise<ListedWorkspacesPageResult> {
	const listed: OrganizationWorkspace[] = [];
	let after: string | null = null;
	for (let pageCount = 0; pageCount < maxWorkspaceListingPages; pageCount += 1) {
		const page: OrganizationAdminCallOutcome<'listOrganizationWorkspaces'> = await props.link.call(
			{
				call: 'listOrganizationWorkspaces',
				body: { operationId: props.nextId(), after, limit: workspaceListingPageLimit },
			},
			props.confirmSecondFactor,
		);
		if (page.kind === 'link-refused') return { kind: 'refused', reason: page.reason.kind };
		if (page.kind !== 'answered') return { kind: 'unavailable' };
		let previous: string | null = after;
		for (const workspace of page.answer.workspaces) {
			if (previous !== null && workspace.workspaceId <= previous) return { kind: 'unavailable' };
			previous = workspace.workspaceId;
		}
		listed.push(...page.answer.workspaces);
		const next: string | null = page.answer.next;
		if (next === null) return { kind: 'listed', workspaces: listed };
		if (next !== previous || next === after) return { kind: 'unavailable' };
		after = next;
	}
	return { kind: 'unavailable' };
}

/**
 * The organization's latest change records (up to 100) and its complete paginated workspace list
 * via `listOrganizationWorkspaces`. Any refusal or broken link ends the overview immediately so
 * no per-page re-mint loop can run.
 */
export async function loadOrganizationAdminOverview(props: {
	readonly link: OrganizationAdminLink;
	readonly confirmSecondFactor: ConfirmSecondFactor;
	readonly nextId: () => string;
}): Promise<OrganizationAdminOverview> {
	const read = await props.link.call(
		{ call: 'readOrganizationChangeRecords', body: { after: null, limit: 100 } },
		props.confirmSecondFactor,
	);
	const reason = refusedReason(read);
	if (reason !== null) return { kind: 'refused', reason };
	if (read.kind !== 'answered' || read.answer.result !== 'records') return { kind: 'unavailable' };
	const listed = await listWorkspacePages({
		link: props.link,
		confirmSecondFactor: props.confirmSecondFactor,
		nextId: props.nextId,
	});
	if (listed.kind !== 'listed') return listed;
	return { kind: 'loaded', records: read.answer.records, workspaces: listed.workspaces };
}

export type RevokeMachineEnrollmentOutcome =
	| { readonly kind: 'revoked' }
	/** No enrollment with that ID in this organization. */
	| { readonly kind: 'not-found' }
	| { readonly kind: 'already-ended' }
	| { readonly kind: 'refused'; readonly reason: string }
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
	| { readonly kind: 'refused'; readonly reason: string }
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
