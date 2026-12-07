import type { WorkspaceMemberCandidateLookup } from '@agent-collaboration/switchboard-auth-ui';

import {
	workspaceMemberCandidateLookupPath,
	workspaceMemberCandidateLookupReplySchema,
} from '#sign-in-core/contracts/organization-membership';

/**
 * The workspace Add member lookup from the browser: one exact email, sent to sign-in's cookie-bound
 * route for the page's own organization, resolved to the one active organization member or a
 * neutral answer. Only a reply in the closed contract is believed; anything else is unavailable.
 */
export async function lookupWorkspaceMemberCandidate(
	request: { readonly organizationId: string; readonly email: string },
	fetchImpl: typeof fetch = fetch,
): Promise<WorkspaceMemberCandidateLookup> {
	let response: Response;
	try {
		response = await fetchImpl(workspaceMemberCandidateLookupPath, {
			method: 'POST',
			credentials: 'same-origin',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ organizationId: request.organizationId, email: request.email }),
		});
	} catch {
		return { kind: 'unavailable' };
	}
	if (response.status === 401 || response.status === 403) return { kind: 'refused' };
	// A malformed email names no active member: it reads as not-found, not as a fault to retry.
	if (response.status === 400) return { kind: 'not-found' };
	// Only a 200 carries an answer; any other status is never read as a found member.
	if (response.status !== 200) return { kind: 'unavailable' };
	const reply = workspaceMemberCandidateLookupReplySchema.safeParse(
		await response.json().catch((): null => null),
	);
	if (!reply.success) return { kind: 'unavailable' };
	switch (reply.data.kind) {
		case 'candidate':
			return {
				kind: 'candidate',
				candidate: {
					personId: reply.data.candidate.personId,
					displayName: reply.data.candidate.displayName,
					email: reply.data.candidate.email,
				},
			};
		case 'not-found':
		case 'refused':
		case 'unavailable':
			return { kind: reply.data.kind };
		default:
			return reply.data satisfies never;
	}
}
