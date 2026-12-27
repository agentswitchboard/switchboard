import type {
	ConfirmSecondFactor,
	OrganizationAdminCallOutcome,
	OrganizationAdminLink,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import type {
	PersonLinkCallName,
	WireApprovalRequestView,
} from '#sign-in-core/person-link/person-link-calls';

/** Request 100 views per page. Central's egress byte budget may shorten any page. */
export const maxPersonApprovalPages = 5;

/** Central never asks a person decision for a second factor; if it did, the answer is no. */
export const declineSecondFactor: ConfirmSecondFactor = async (): Promise<boolean> => false;

/** Why no answer came back: the grant is missing, or the same call is safe to repeat. */
export type PersonApprovalsFailure =
	| { readonly kind: 'not-permitted' }
	| { readonly kind: 'unavailable' };

export function personApprovalsFailureOf<Name extends PersonLinkCallName>(
	outcome: Exclude<OrganizationAdminCallOutcome<Name>, { readonly kind: 'answered' }>,
): PersonApprovalsFailure {
	return outcome.kind === 'link-refused' && outcome.reason.kind === 'notPermitted'
		? { kind: 'not-permitted' }
		: { kind: 'unavailable' };
}

interface LoadedApprovals {
	readonly kind: 'loaded';
	readonly views: readonly WireApprovalRequestView[];
	readonly hasMore: boolean;
}

export type PersonApprovalsLoad = LoadedApprovals | PersonApprovalsFailure;

interface ApprovalListingOptions {
	readonly link: OrganizationAdminLink;
	readonly filter: 'waiting' | 'all';
	readonly alreadyListed?: ReadonlySet<string>;
}

type ApprovalBatch =
	| (LoadedApprovals & { readonly requestIds: readonly string[] })
	| PersonApprovalsFailure;

/** Keep Central’s first view of each request across pages and filters. */
export function loadApprovalBatch(props: ApprovalListingOptions): Promise<ApprovalBatch> {
	const requestIds: string[] = [];
	const seen = new Set<string>(props.alreadyListed);
	const views: WireApprovalRequestView[] = [];

	async function listPage(page: number, cursor?: string): Promise<ApprovalBatch> {
		const listed: OrganizationAdminCallOutcome<'listPersonApprovals'> = await props.link.call(
			{
				call: 'listPersonApprovals',
				body:
					cursor === undefined
						? { filter: props.filter, limit: 100 }
						: { filter: props.filter, cursor, limit: 100 },
			},
			declineSecondFactor,
		);
		if (listed.kind !== 'answered') return personApprovalsFailureOf(listed);
		for (const item of listed.answer.items) {
			if (seen.has(item.requestId)) continue;
			seen.add(item.requestId);
			requestIds.push(item.requestId);
			views.push(item);
		}
		const next = listed.answer.next;
		if (next === null || next === cursor)
			return { kind: 'loaded', views, requestIds, hasMore: false };
		if (page === maxPersonApprovalPages)
			return { kind: 'loaded', views, requestIds, hasMore: true };
		return listPage(page + 1, next);
	}

	return listPage(1);
}

export async function loadPersonApprovals(
	props: ApprovalListingOptions,
): Promise<PersonApprovalsLoad> {
	const batch = await loadApprovalBatch(props);
	if (batch.kind !== 'loaded') return batch;
	return { kind: 'loaded', views: batch.views, hasMore: batch.hasMore };
}
