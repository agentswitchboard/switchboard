import {
	akpMlDsa65PublicJwkSchema,
	validateAkpJwksDocument,
	type SignInAkpJwksDocument,
} from '@agent-collaboration/tool-access/contracts';
import { z } from 'zod';

import { expectedWorkspaceRecordsSchema } from '#worker-host/deployed-checks/deployed-check-suites/analytics-observations';

const workerNameSchema = z.string().regex(/^[a-z0-9-]+$/u);
const httpsOriginSchema = z
	.url()
	.refine((value) => {
		const parsed = new URL(value);
		return (
			parsed.protocol === 'https:' &&
			parsed.pathname === '/' &&
			parsed.search === '' &&
			parsed.hash === '' &&
			parsed.username === '' &&
			parsed.password === ''
		);
	})
	.transform((value) => new URL(value).origin);
const privateWorkerSchema = z.strictObject({
	name: workerNameSchema,
	origin: httpsOriginSchema,
	workerId: z.string().min(1).optional(),
});
export const privateOrganizationSchema = z.strictObject({
	label: workerNameSchema,
	organizationId: z.uuid(),
});
export const privateWorkspaceSchema = expectedWorkspaceRecordsSchema.element.extend({
	label: workerNameSchema,
	credential: z.string().min(16),
	approvalKeyHex: z.string().regex(/^[a-f0-9]{64}$/u),
});
export const privateDeployFileSchema = z
	.strictObject({
		runId: z.string().regex(/^[a-z0-9-]{8,70}$/u),
		accountId: z.string().regex(/^[a-f0-9]{32}$/u),
		portalA: privateWorkerSchema,
		portalB: privateWorkerSchema,
		helper: privateWorkerSchema,
		analyticsDataset: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/u),
		agentId: z.string().min(1),
		otherAgentId: z.string().min(1),
		signingKeyId: akpMlDsa65PublicJwkSchema.unwrap().shape.kid,
		privateSigningJwk: akpMlDsa65PublicJwkSchema
			.unwrap()
			.pick({ kty: true, alg: true, pub: true })
			.extend({
				priv: z
					.string()
					.length(43)
					.regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u),
			}),
		admissionSecret: z.string().min(16),
		access: z.strictObject({
			clientId: z.string().min(1),
			clientSecret: z.string().min(1),
			ownerEmail: z.email().optional(),
			serviceTokenId: z.string().min(1).optional(),
			applicationAId: z.string().min(1).optional(),
			applicationBId: z.string().min(1).optional(),
		}),
		organizations: z.tuple([privateOrganizationSchema, privateOrganizationSchema]),
		workspaces: z.tuple([privateWorkspaceSchema, privateWorkspaceSchema, privateWorkspaceSchema]),
		evidenceDirectory: z.string().min(1),
		logFile: z.string().min(1),
		analyticsSqlFile: z.string().min(1),
	})
	.superRefine((value, context) => {
		if (
			value.organizations[0].organizationId === value.organizations[1].organizationId ||
			value.workspaces[0].organizationId !== value.organizations[0].organizationId ||
			value.workspaces[1].organizationId !== value.organizations[0].organizationId ||
			value.workspaces[2].organizationId !== value.organizations[1].organizationId ||
			new Set(value.workspaces.map((workspace) => workspace.workspaceId)).size !== 3 ||
			new Set(value.workspaces.map((workspace) => workspace.label)).size !== 3 ||
			new Set(value.workspaces.map((workspace) => workspace.credential)).size !== 3 ||
			new Set(value.workspaces.map((workspace) => workspace.approvalKeyHex)).size !== 3 ||
			value.organizations[0].label === value.organizations[1].label ||
			value.agentId === value.otherAgentId ||
			new Set([value.portalA.name, value.portalB.name, value.helper.name]).size !== 3
		)
			context.addIssue({
				code: 'custom',
				message: 'Test identities, Workers and credentials must be distinct.',
			});
	});
export type PrivateDeployFile = z.infer<typeof privateDeployFileSchema>;
/** One ephemeral issuer per helper run. Publish only the public projection. */
export function helperPublicJwks(configuration: PrivateDeployFile): SignInAkpJwksDocument {
	const { kty, alg, pub } = configuration.privateSigningJwk;
	return validateAkpJwksDocument({
		key_set_order: { restore_epoch: 0, generation: 1 },
		keys: [{ kty, alg, pub, kid: configuration.signingKeyId, use: 'sig' }],
	});
}
export type PrivateOrganization = z.infer<typeof privateOrganizationSchema>;
export type PrivateWorkspace = z.infer<typeof privateWorkspaceSchema>;

export const renderSelectionSchema = z.strictObject({
	worker: z.enum(['all', 'a', 'b', 'helper']).default('all'),
	workersDev: z.boolean().default(false),
});
export type RenderSelection = z.infer<typeof renderSelectionSchema>;
