import { defineCardDeclaration } from '@agent-collaboration/switchboard-genui/card-declarations';
import { z } from 'zod';

z.config({ jitless: true });

/** Removes one of the person's own passkeys; it runs only on Security, after the trusted dialog. */
export const removePasskeyDeclaration = defineCardDeclaration({
	cardKind: 'removePasskey',
	title: 'Remove passkey',
	description: 'Removes one of the signed-in person’s own passkeys, chosen by its passkey id.',
	fields: [
		{
			fieldId: 'passkeyId',
			label: 'Passkey',
			valueSchema: z.string().min(1).max(256),
			secret: false,
		},
	],
	actions: [{ actionId: 'remove', label: 'Remove passkey', effect: 'commit', destructive: true }],
});
