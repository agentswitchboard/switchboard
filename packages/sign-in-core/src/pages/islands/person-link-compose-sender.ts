import type { ComposeSendRequest } from '@agent-collaboration/switchboard-ui/compose-draft';

import {
	createOrganizationAdminLink,
	type OrganizationAdminCallOutcome,
	type OrganizationAdminLink,
	type PersonLinkCallPorts,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import {
	postTextSchema,
	type PersonBoardRefusalReason,
	type PersonDirectNudgeRefusalReason,
} from '#sign-in-core/person-link/workspace-boards-wire';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

/** Why a send did not land, in the floating composer's own terms. */
export type ComposeSendFailure = 'refused' | 'uncertain' | 'network';

/**
 * What became of one compose send. `confirmed` means central answered `posted` or `delivered`
 * for the request's operation ID; anything else keeps the draft and its pending operation ID, so
 * sending again repeats the very same request.
 */
export type ComposeSendResult =
	| { readonly kind: 'confirmed' }
	| { readonly kind: 'failed'; readonly failure: ComposeSendFailure; readonly message: string };

/** Sends one compose request (a Board post or a direct nudge) with its own operation ID. */
export type ComposeRequestSender = (request: ComposeSendRequest) => Promise<ComposeSendResult>;

const boardRefusalMessages: Readonly<Record<PersonBoardRefusalReason['kind'], string>> = {
	notPermitted: 'You can’t post on this workspace’s Board.',
	threadNotFound: 'That thread is not in this workspace.',
	threadArchived: 'That thread is archived and takes no new posts.',
	requestIdReused:
		'Switchboard already used this request for a different message. Edit it to send again.',
	invalidAddressee: 'Someone this post names can’t be addressed on this thread.',
};

const nudgeRefusalMessages: Readonly<Record<PersonDirectNudgeRefusalReason['kind'], string>> = {
	sessionClosed: 'That agent session is closed and takes no new messages.',
	notPermitted: 'You can’t nudge agents in this workspace.',
	unknownSession: 'That agent session is not known in this workspace.',
	machineNotAllowed: 'That Mac is not allowed in this workspace.',
	requestIdReused:
		'Switchboard already used this request for a different message. Edit it to send again.',
};

/** Central's `PostText`: 1 to 65 536 UTF-8 bytes, no control character but line feed and tab. */
const invalidPostTextMessage =
	'The message is too long or holds a control character Switchboard does not accept.';

const noAnswerMessage =
	'Switchboard did not confirm it. The same request is safe to send again and never posts twice.';

function failedWithoutAnswer(
	outcome: Exclude<OrganizationAdminCallOutcome<'postToThread'>, { readonly kind: 'answered' }>,
): ComposeSendResult {
	switch (outcome.kind) {
		case 'link-refused':
			if (outcome.reason.kind === 'centralFault')
				return { kind: 'failed', failure: 'uncertain', message: noAnswerMessage };
			return {
				kind: 'failed',
				failure: 'refused',
				message: `Switchboard refused the call (${outcome.reason.kind}).`,
			};
		case 'signed-out':
		case 'unavailable':
		case 'not-confirmed':
			return { kind: 'failed', failure: 'uncertain', message: noAnswerMessage };
		default:
			return outcome satisfies never;
	}
}

/**
 * The default sender: `postToThread` for a Board reply and `sendPersonDirectNudge` for a nudge,
 * over the person's own link to central, with the request's operation ID carried unchanged. Each
 * call is sent once; a lost answer is never resent here, only by the person pressing Send again.
 */
export function createPersonLinkComposeSender(props: {
	readonly organizationId: OrganizationId;
	readonly ports: PersonLinkCallPorts;
	readonly link?: OrganizationAdminLink;
}): ComposeRequestSender {
	let link: OrganizationAdminLink | null = props.link ?? null;
	function currentLink(): OrganizationAdminLink {
		link ??= createOrganizationAdminLink({
			organizationId: props.organizationId,
			ports: props.ports,
		});
		return link;
	}
	return async (request): Promise<ComposeSendResult> => {
		const { target } = request;
		if (!postTextSchema.safeParse(request.markdown).success)
			return { kind: 'failed', failure: 'refused', message: invalidPostTextMessage };
		switch (target.kind) {
			case 'boardThread': {
				const outcome = await currentLink().sendOnce({
					call: 'postToThread',
					body: {
						operationId: request.operationId,
						workspaceId: target.workspaceId,
						threadId: target.threadId,
						body: request.markdown,
						addressees: [],
					},
				});
				if (outcome.kind !== 'answered') return failedWithoutAnswer(outcome);
				return outcome.answer.result === 'posted'
					? { kind: 'confirmed' }
					: {
							kind: 'failed',
							failure: 'refused',
							message: boardRefusalMessages[outcome.answer.reason.kind],
						};
			}
			case 'directNudge': {
				const outcome = await currentLink().sendOnce({
					call: 'sendPersonDirectNudge',
					body: {
						operationId: request.operationId,
						workspaceId: target.workspaceId,
						targetMachineId: target.machineId,
						targetSessionId: target.sessionId,
						body: request.markdown,
					},
				});
				if (outcome.kind !== 'answered') return failedWithoutAnswer(outcome);
				return outcome.answer.result === 'delivered'
					? { kind: 'confirmed' }
					: {
							kind: 'failed',
							failure: 'refused',
							message: nudgeRefusalMessages[outcome.answer.reason.kind],
						};
			}
			default:
				return target satisfies never;
		}
	};
}
