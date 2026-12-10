import { defineCardDeclaration } from '@agent-collaboration/switchboard-genui/card-declarations';
import { z } from 'zod';

z.config({ jitless: true });

/**
 * A new workspace in the person's organization. The name must hold a non-space character and at
 * most 120 characters. It is written as a pattern rather than `.trim()` because JSON Schema cannot
 * express a trim, and the model's tool schema must accept exactly what this field accepts (R10).
 */
export const createWorkspaceDeclaration = defineCardDeclaration({
	cardKind: 'createWorkspace',
	title: 'New workspace',
	description:
		'Creates a new workspace in the organization with a name and an optional description.',
	fields: [
		{
			fieldId: 'name',
			label: 'Workspace name',
			valueSchema: z.string().min(1).max(120).regex(/\S/u),
			secret: false,
		},
		{
			fieldId: 'description',
			label: 'Description',
			valueSchema: z.string().max(500),
			secret: false,
			multiline: true,
		},
	],
	actions: [
		{ actionId: 'create', label: 'Create workspace', effect: 'commit', destructive: false },
	],
});
