import '#sign-in-core/person-link/zod-without-jit';
import { z } from 'zod';

import {
	joinRequestDecisionSchema,
	joinRequestResolutionSchema,
	joinRequestStateSchema,
} from '#sign-in-core/person-link/request-resolution-wire';

/**
 * Central's `mcpPerson` call: the connector catalog, accounts, workspace attachments, policy
 * proposals and one-call tool approvals. `person-link-wire-parity.ts` checks these schemas against
 * `central-person-link.gen.ts` at compile time. No page sends this call yet.
 */

const uuidV7 = z.uuidv7();
const centralTime = z.iso.datetime({ offset: true });
const revision = z.number().int();
/** `McpToolName`: 1 to 128 UTF-8 bytes without control characters. */
const toolName = z
	.string()
	.min(1)
	.refine((name) => !/\p{Cc}/u.test(name) && new TextEncoder().encode(name).byteLength <= 128, {
		message: 'Expected 1 to 128 UTF-8 bytes without control characters',
	});
/** `AttachmentAlias`: 1 to 32 characters, with no `__`, which separates it from a tool's name. */
const attachmentAlias = z
	.string()
	.max(32)
	.regex(/^[a-z](?:_?[a-z0-9])*$/u);

const toolRuleMode = z.enum(['allow', 'ask', 'deny', 'autoDecide']);
const backendKind = z.enum(['remoteMcp', 'saasApi']);
const connectorAuthMode = z.enum([
	'noAuth',
	'oauth2McpDcr',
	'oauth2Cimd',
	'oauth2PlatformApp',
	'oauth2OrgByoApp',
	'apiKey',
]);
const connectorScope = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('org') }),
	z.strictObject({ kind: z.literal('personal'), ownerPersonId: uuidV7 }),
	z.strictObject({ kind: z.literal('workspacePrivate'), workspaceId: uuidV7 }),
]);
const connectorDefaults = z.strictObject({
	defaultMode: toolRuleMode,
	perTool: z.record(toolName, toolRuleMode),
});
const toolDescriptors = z.array(
	z.strictObject({
		toolName,
		schemaRevision: revision.min(1),
		inputSchema: z.unknown(),
		requiredScopes: z.array(z.string().min(1)),
	}),
);
const accountOwnership = z.discriminatedUnion('kind', [
	z.strictObject({ kind: z.literal('orgShared') }),
	z.strictObject({ kind: z.literal('personalOwnerOnly'), ownerPersonId: uuidV7 }),
]);
const subjectPolicy = z.enum(['allMembersAndMachines', 'explicitAllowlist', 'ownerOnly']);
const loadingMode = z.enum(['indirect', 'direct']);
const attachmentState = z.enum(['enabled', 'paused', 'detached']);
const grantSubjectKind = z.enum(['machine', 'workspaceBot', 'person']);
const grantCeiling = z.enum(['inherit', 'ask', 'deny']);
const grantState = z.enum(['active', 'revoked']);
const toolRuleSetting = z.discriminatedUnion('source', [
	z.strictObject({ source: z.literal('inherit') }),
	z.strictObject({ source: z.literal('explicit'), mode: toolRuleMode }),
]);

/** `McpPersonOp`: every operation of the call, by its `operation` name. */
export const mcpPersonOpSchema = z.discriminatedUnion('operation', [
	z.strictObject({
		operation: z.literal('registerConnector'),
		operationId: uuidV7,
		scope: connectorScope,
		displayName: z.string(),
		endpointUrl: z.string(),
		backendKind,
		authMode: connectorAuthMode,
		defaults: connectorDefaults,
		orgHardCeiling: toolRuleMode.nullable().optional(),
		tools: toolDescriptors,
	}),
	z.strictObject({
		operation: z.literal('updateConnectorTools'),
		operationId: uuidV7,
		connectorId: uuidV7,
		expectedCatalogRevision: revision,
		tools: toolDescriptors,
	}),
	z.strictObject({
		operation: z.literal('listConnectors'),
		workspaceId: uuidV7.nullable().optional(),
	}),
	z.strictObject({
		operation: z.literal('startAccountConnect'),
		operationId: uuidV7,
		connectGrantToken: z.string(),
		connectorId: uuidV7,
		ownership: accountOwnership,
		reconnectAccountId: uuidV7.nullable().optional(),
	}),
	z.strictObject({
		operation: z.literal('disconnectAccount'),
		operationId: uuidV7,
		accountId: uuidV7,
	}),
	z.strictObject({ operation: z.literal('listAccounts') }),
	z.strictObject({
		operation: z.literal('attachConnector'),
		operationId: uuidV7,
		workspaceId: uuidV7,
		connectorId: uuidV7,
		binding: z.discriminatedUnion('kind', [
			z.strictObject({ kind: z.literal('noAuth') }),
			z.strictObject({ kind: z.literal('orgShared'), accountId: uuidV7 }),
			z.strictObject({ kind: z.literal('personalOwnerOnly'), ownerPersonId: uuidV7 }),
		]),
		alias: attachmentAlias,
		workspaceManagerCeiling: toolRuleMode,
		subjectPolicy,
		loadingMode,
	}),
	z.strictObject({
		operation: z.literal('bindPersonalAccount'),
		operationId: uuidV7,
		attachmentId: uuidV7,
		accountId: uuidV7,
	}),
	z.strictObject({
		operation: z.literal('setAttachmentCeiling'),
		operationId: uuidV7,
		attachmentId: uuidV7,
		workspaceManagerCeiling: toolRuleMode,
	}),
	z.strictObject({
		operation: z.literal('setOwnerPersonalDefault'),
		operationId: uuidV7,
		attachmentId: uuidV7,
		ownerPersonalDefault: toolRuleMode,
	}),
	z.strictObject({
		operation: z.literal('setAttachmentState'),
		operationId: uuidV7,
		attachmentId: uuidV7,
		state: attachmentState,
	}),
	z.strictObject({
		operation: z.literal('setSubjectGrant'),
		operationId: uuidV7,
		attachmentId: uuidV7,
		subjectKind: grantSubjectKind,
		subjectId: z.string(),
		ceiling: grantCeiling,
		state: grantState,
	}),
	z.strictObject({
		operation: z.literal('previewPolicyChange'),
		operationId: uuidV7,
		attachmentId: uuidV7,
		rules: z.array(z.strictObject({ toolName, setting: toolRuleSetting })),
	}),
	z.strictObject({
		operation: z.literal('confirmPolicyProposal'),
		operationId: uuidV7,
		proposalId: uuidV7,
	}),
	z.strictObject({ operation: z.literal('readWorkspaceMcp'), workspaceId: uuidV7 }),
	z.strictObject({
		operation: z.literal('listMcpToolApprovals'),
		workspaceId: uuidV7.nullable().optional(),
		filter: z.enum(['waiting', 'all']),
		cursor: uuidV7.nullable().optional(),
		limit: z.number().int().min(1),
	}),
	z.strictObject({ operation: z.literal('readMcpToolApproval'), approvalId: uuidV7 }),
	z.strictObject({
		operation: z.literal('readMcpToolArguments'),
		approvalId: uuidV7,
		/** A UTF-8 byte offset, never a JavaScript string index. */
		fromByte: z.number().int().min(0),
	}),
	z.strictObject({
		operation: z.literal('decideMcpToolApproval'),
		operationId: uuidV7,
		approvalId: uuidV7,
		decision: joinRequestDecisionSchema,
	}),
]);
export type McpPersonOp = z.infer<typeof mcpPersonOpSchema>;

const connectorView = z.strictObject({
	connectorId: uuidV7,
	scope: connectorScope,
	displayName: z.string(),
	endpointUrl: z.string(),
	backendKind,
	authMode: connectorAuthMode,
	defaults: connectorDefaults,
	orgHardCeiling: toolRuleMode.nullable(),
	tools: toolDescriptors,
	toolSchemaRevision: revision,
	catalogRevision: revision,
	state: z.enum(['registered', 'disabled', 'removed']),
});
const accountView = z.strictObject({
	accountId: uuidV7,
	connectorId: uuidV7,
	ownership: accountOwnership,
	providerSubject: z.string().nullable(),
	grantedScopes: z.array(z.string()),
	pinnedHosts: z.array(z.string()),
	accessState: z.enum(['replacing', 'connected', 'disconnecting', 'disconnected']),
	credentialState: z.enum(['active', 'degraded', 'reauthRequired']),
	accountGeneration: revision,
});
const attachmentView = z.strictObject({
	attachmentId: uuidV7,
	workspaceId: uuidV7,
	connectorId: uuidV7,
	binding: z.discriminatedUnion('kind', [
		z.strictObject({ kind: z.literal('noAuth') }),
		z.strictObject({ kind: z.literal('orgShared'), accountId: uuidV7 }),
		z.strictObject({
			kind: z.literal('personalOwnerOnly'),
			ownerPersonId: uuidV7,
			accountId: uuidV7.nullable(),
			ownerPersonalDefault: toolRuleMode,
		}),
	]),
	workspaceManagerCeiling: toolRuleMode,
	subjectPolicy,
	alias: attachmentAlias,
	loadingMode,
	state: attachmentState,
	attachmentRevision: revision,
	workspacePolicyRevision: revision,
});
const subjectGrantView = z.strictObject({
	grantId: uuidV7,
	attachmentId: uuidV7,
	subjectKind: grantSubjectKind,
	subjectId: z.string(),
	ceiling: grantCeiling,
	state: grantState,
});
const toolRuleView = z.strictObject({
	toolName,
	setting: toolRuleSetting,
	reviewedToolSchemaRevision: revision,
});
const policyProposalView = z.strictObject({
	proposalId: uuidV7,
	workspaceId: uuidV7,
	attachmentId: uuidV7,
	createdByPersonId: uuidV7,
	expectedPolicyRevision: revision,
	expectedCatalogRevision: revision,
	expectedAttachmentRevision: revision,
	changes: z.array(
		z.strictObject({ toolName, before: toolRuleView.nullable(), after: toolRuleView }),
	),
	state: z.enum(['proposed', 'accepted', 'rejected', 'superseded', 'expired']),
	expiresAt: centralTime,
});
const mcpToolApprovalCard = z.strictObject({
	approvalId: uuidV7,
	operationId: uuidV7,
	workspaceId: uuidV7,
	caller: z.discriminatedUnion('kind', [
		z.strictObject({
			kind: z.literal('machineSession'),
			centralSessionId: uuidV7,
			machineId: uuidV7,
			routerRunId: uuidV7.nullable(),
		}),
		z.strictObject({ kind: z.literal('personOauth'), personId: uuidV7 }),
		z.strictObject({ kind: z.literal('workspaceBot'), botId: uuidV7 }),
	]),
	attachmentId: uuidV7,
	alias: attachmentAlias,
	toolName,
	accountId: uuidV7.nullable(),
	intentDigest: z.string(),
	requiredApproverPersonId: uuidV7.nullable(),
	state: joinRequestStateSchema,
	resolutionReason: joinRequestResolutionSchema.nullable(),
	decidedByPersonId: uuidV7.nullable(),
	decidedAt: centralTime.nullable(),
	consumedAt: centralTime.nullable(),
	expiresAt: centralTime,
	createdAt: centralTime,
});
const mcpToolArguments = z.discriminatedUnion('kind', [
	z.strictObject({
		kind: z.literal('part'),
		text: z.string().min(1),
		fromByte: z.number().int().min(0),
		nextByte: z.number().int().min(1).nullable(),
		totalBytes: z.number().int().min(1),
	}),
	z.strictObject({ kind: z.literal('expired') }),
]);

/** `McpPersonReply`: Central's answer, by its `result` name. */
export const mcpPersonReplySchema = z.discriminatedUnion('result', [
	z.strictObject({ result: z.literal('connector'), connector: connectorView }),
	z.strictObject({ result: z.literal('connectors'), connectors: z.array(connectorView) }),
	z.strictObject({
		result: z.literal('ceremonyPrepared'),
		ceremony: z.strictObject({
			accountId: uuidV7,
			ceremonyId: uuidV7,
			expectedPriorGeneration: revision,
			targetGeneration: revision,
		}),
	}),
	z.strictObject({ result: z.literal('account'), account: accountView }),
	z.strictObject({ result: z.literal('accounts'), accounts: z.array(accountView) }),
	z.strictObject({ result: z.literal('attachment'), attachment: attachmentView }),
	z.strictObject({ result: z.literal('subjectGrant'), grant: subjectGrantView }),
	z.strictObject({ result: z.literal('proposal'), proposal: policyProposalView }),
	z.strictObject({
		result: z.literal('workspaceMcp'),
		attachments: z.array(
			z.strictObject({
				attachment: attachmentView,
				grants: z.array(subjectGrantView),
				rules: z.array(toolRuleView),
			}),
		),
	}),
	z.strictObject({
		result: z.literal('approvals'),
		approvals: z.array(mcpToolApprovalCard),
		next: uuidV7.nullable(),
	}),
	z.strictObject({ result: z.literal('approval'), approval: mcpToolApprovalCard }),
	z.strictObject({ result: z.literal('toolArguments'), arguments: mcpToolArguments }),
	z.strictObject({
		result: z.literal('refused'),
		reason: z.discriminatedUnion('kind', [
			z.strictObject({ kind: z.literal('notPermitted') }),
			z.strictObject({ kind: z.literal('notFound') }),
			z.strictObject({ kind: z.literal('conflict') }),
			z.strictObject({ kind: z.literal('staleRevision') }),
			z.strictObject({ kind: z.literal('modeNotAvailable') }),
			z.strictObject({ kind: z.literal('invalidBinding') }),
			z.strictObject({ kind: z.literal('alreadyTerminal') }),
			z.strictObject({ kind: z.literal('operationConflict') }),
			z.strictObject({ kind: z.literal('invalidConnectGrant') }),
			z.strictObject({ kind: z.literal('connectGrantUnavailable') }),
			z.strictObject({ kind: z.literal('invalidRequest') }),
			z.strictObject({ kind: z.literal('invalidPosition') }),
		]),
	}),
]);
export type McpPersonReply = z.infer<typeof mcpPersonReplySchema>;

export const mcpPersonCalls = {
	mcpPerson: { body: mcpPersonOpSchema, answer: mcpPersonReplySchema },
} as const;
