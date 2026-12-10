import {
	cardStringSchema,
	defineCardDeclaration,
} from '@agent-collaboration/switchboard-genui/card-declarations';

/**
 * The person's answer to one pending approval request. The agent may prepare Approve or Decline
 * as highlighted (R12); the request stays pending until the person presses one.
 */
export const approvalDecisionDeclaration = defineCardDeclaration({
	cardKind: 'approvalDecision',
	title: 'Approval decision',
	description: 'Approves or declines one pending approval request, with an optional note.',
	fields: [
		{
			fieldId: 'requestId',
			label: 'Request',
			valueSchema: cardStringSchema({ minLength: 1, maxLength: 128 }),
			secret: false,
		},
		{
			fieldId: 'note',
			label: 'Note',
			valueSchema: cardStringSchema({ maxLength: 500 }),
			secret: false,
		},
	],
	actions: [
		{ actionId: 'approve', label: 'Approve', effect: 'commit', destructive: false },
		{ actionId: 'decline', label: 'Decline', effect: 'commit', destructive: false },
	],
});
