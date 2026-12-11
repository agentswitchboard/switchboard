import {
	cardStringSchema,
	defineCardDeclaration,
} from '@agent-collaboration/switchboard-genui/card-declarations';

/** Removes one of the person's own passkeys; it runs only on Security, after the trusted dialog. */
export const removePasskeyDeclaration = defineCardDeclaration({
	cardKind: 'removePasskey',
	title: 'Remove passkey',
	description: 'Removes one of the signed-in person’s own passkeys, chosen by its passkey id.',
	fields: [
		{
			fieldId: 'passkeyId',
			label: 'Passkey',
			valueSchema: cardStringSchema({ minLength: 1, maxLength: 256 }),
			secret: false,
		},
	],
	actions: [{ actionId: 'remove', label: 'Remove passkey', effect: 'commit', destructive: true }],
});
