import type {
	AuditRecord,
	LinkCallRefusal,
	PersonLinkCallAnswer,
	PersonLinkCallBody,
	PersonLinkCallName,
} from '#sign-in-core/person-link/person-link-calls';

import {
	readWorkspacesPage,
	type ConfirmSecondFactor,
	type OrganizationAdminCallOutcome,
	type OrganizationAdminLink,
	type OrganizationAdminOverview,
} from '../organization-admin-calls';

type RefusalKind = Extract<
	PersonLinkCallAnswer<PersonLinkCallName>,
	{ result: 'refused' }
>['reason']['kind'];
type LoadedOrganizationAdminOverview = Extract<
	OrganizationAdminOverview,
	{ readonly kind: 'loaded' }
>;

interface OverviewFailureObserver {
	readonly onFailure?: (
		failure: Exclude<
			OrganizationAdminCallOutcome<'listOrganizationWorkspaces'>,
			{ kind: 'answered' }
		>,
	) => void;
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
	if (read.kind === 'link-refused') return { kind: 'refused', reason: read.reason.kind };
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
