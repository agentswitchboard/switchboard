import type { SwitchboardDestination } from '@agent-collaboration/switchboard-ui/shell';
import { defineCatalog, type Spec } from '@json-render/core';
import { schema } from '@json-render/react/schema';
import { z } from 'zod';

z.config({ jitless: true });

export const DestinationSchema: z.ZodType<SwitchboardDestination> = z.enum([
	'approvals',
	'workspaces',
	'machines',
	'people',
	'security',
]);

export type { SwitchboardDestination };

/**
 * Live DEL-UI-3 destinations reachable through the Request Bar composer.
 * `machines` is added in DEL-UI-5 once D9 opens.
 */
export const ComposerDestinationSchema = z.enum(['approvals', 'workspaces', 'people', 'security']);

export type ComposerDestination = z.infer<typeof ComposerDestinationSchema>;

export const ComposerViewerRoleSchema = z.enum(['owner', 'member']);
export type ComposerViewerRole = z.infer<typeof ComposerViewerRoleSchema>;

export const KnownWorkspaceSummarySchema = z.strictObject({
	id: z.string().min(1).max(128),
	name: z.string().max(120),
});

export type KnownWorkspaceSummary = z.infer<typeof KnownWorkspaceSummarySchema>;

export const KnownPasskeySummarySchema = z.strictObject({
	id: z.string().min(1).max(256),
	label: z.string().max(120),
});

export type KnownPasskeySummary = z.infer<typeof KnownPasskeySummarySchema>;

/**
 * Non-secret UI context forwarded by `POST /api/ui/compose` to the stateless composer proxy.
 * Strictly rejects unknown keys so callers cannot accidentally smuggle credentials or cookies.
 */
export const ComposerProxyRequestSchema = z.strictObject({
	submissionId: z.string().uuid(),
	prompt: z.string().trim().min(1).max(600),
	destination: ComposerDestinationSchema,
	organizationName: z.string().max(120),
	viewerRole: ComposerViewerRoleSchema,
	activeProposalKind: z.enum(['createWorkspace', 'removePasskey']).nullable(),
	knownWorkspaces: z.array(KnownWorkspaceSummarySchema).max(50),
	knownPasskeys: z.array(KnownPasskeySummarySchema).max(50),
	pendingApprovalCount: z.number().int().min(0),
});

export type ComposerProxyRequest = z.infer<typeof ComposerProxyRequestSchema>;

export const MAX_COMPOSER_CONTEXT_ITEMS = 50;
export const MAX_COMPOSER_LABEL_LENGTH = 120;
export const MAX_COMPOSER_TABLE_ROWS = 50;
export const MAX_COMPOSER_TITLE_LENGTH = 160;
export const MAX_COMPOSER_SUBTITLE_LENGTH = 240;
export const MAX_COMPOSER_PROMPT_LENGTH = 600;

export function truncateComposerText(value: string, maxLength: number): string {
	return value.length <= maxLength ? value : value.slice(0, maxLength);
}

export function clampComposerContext(input: {
	readonly organizationName: string;
	readonly knownWorkspaces: readonly KnownWorkspaceSummary[];
	readonly knownPasskeys: readonly KnownPasskeySummary[];
	readonly pendingApprovalCount: number;
}): {
	readonly organizationName: string;
	readonly knownWorkspaces: readonly KnownWorkspaceSummary[];
	readonly knownPasskeys: readonly KnownPasskeySummary[];
	readonly pendingApprovalCount: number;
} {
	return {
		organizationName: truncateComposerText(input.organizationName, MAX_COMPOSER_LABEL_LENGTH),
		knownWorkspaces: input.knownWorkspaces.slice(0, MAX_COMPOSER_CONTEXT_ITEMS).map((ws) => ({
			id: truncateComposerText(ws.id, 128),
			name: truncateComposerText(ws.name, MAX_COMPOSER_LABEL_LENGTH),
		})),
		knownPasskeys: input.knownPasskeys.slice(0, MAX_COMPOSER_CONTEXT_ITEMS).map((pk) => ({
			id: truncateComposerText(pk.id, 256),
			label: truncateComposerText(pk.label, MAX_COMPOSER_LABEL_LENGTH),
		})),
		pendingApprovalCount: Math.max(0, Math.floor(input.pendingApprovalCount)),
	};
}

/**
 * Closed DEL-UI-3 editable proposal union (E4).
 * `revokeMachine` is added in DEL-UI-5 once D9 opens.
 */
export const ProposalPayloadSchema = z.discriminatedUnion('proposalKind', [
	z.strictObject({
		proposalKind: z.literal('createWorkspace'),
		name: z.string().max(120),
		description: z.string().max(500),
	}),
	z.strictObject({
		proposalKind: z.literal('removePasskey'),
		passkeyId: z.string().min(1).max(256),
	}),
]);

export type SwitchboardProposalPayload = z.infer<typeof ProposalPayloadSchema>;

export const CLOSED_SWITCHBOARD_ACTION_NAMES = [
	'composer.clarify',
	'composer.clear',
	'proposal.discard',
	'proposal.submit',
	'navigation.open',
] as const;

export type ClosedSwitchboardActionName = (typeof CLOSED_SWITCHBOARD_ACTION_NAMES)[number];

const closedActionNameSet: ReadonlySet<string> = new Set(CLOSED_SWITCHBOARD_ACTION_NAMES);

export function isClosedSwitchboardActionName(name: string): name is ClosedSwitchboardActionName {
	return closedActionNameSet.has(name);
}

/**
 * Closed Switchboard @json-render catalog (Zod v4 jitless).
 * Every component prop object and action param object uses `z.strictObject` so unknown keys
 * fail closed instead of being silently stripped.
 */
export const switchboardCatalog = defineCatalog(schema, {
	components: {
		SectionStack: {
			props: z.strictObject({
				title: z.string().min(1).max(160),
				subtitle: z.string().max(240).optional(),
			}),
			slots: ['default'],
			description:
				'Top-level layout container grouping composed sections with a heading and optional subtitle.',
		},
		ClarifyChoices: {
			props: z.strictObject({
				question: z.string().min(1).max(200),
				choices: z
					.array(
						z.strictObject({
							label: z.string().min(1).max(80),
							refinedPrompt: z.string().min(1).max(600),
						}),
					)
					.min(2)
					.max(4),
			}),
			description:
				'Renders 2 to 4 clickable disambiguation choices when the user request is ambiguous.',
		},
		DataTable: {
			props: z.strictObject({
				title: z.string().min(1).max(160),
				columns: z.array(z.string().min(1).max(60)).min(1).max(6),
				rows: z.array(z.array(z.string().max(240)).max(6)).max(50),
				emptyMessage: z.string().min(1).max(200),
			}),
			description: 'Read-only tabular summary for workspaces, passkeys, people, or filtered items.',
		},
		EditableProposalCard: {
			props: z.strictObject({
				mode: z.literal('propose'),
				payload: ProposalPayloadSchema,
				advisoryTitle: z.string().min(1).max(120),
				confirmLabel: z.string().min(1).max(60),
			}),
			description:
				'Editable mutation proposal card for createWorkspace or removePasskey. Mutations require explicit human click.',
		},
		ApprovalSummaryList: {
			props: z.strictObject({
				filter: z.enum(['all', 'machine-login']),
				workspaceId: z.string().min(1).max(128).optional(),
			}),
			description: 'Read-only filtered summary of pending approvals in the active organization.',
		},
		StatusNotice: {
			props: z.strictObject({
				tone: z.enum(['info', 'warning', 'destructive']),
				title: z.string().min(1).max(120),
				detail: z.string().min(1).max(400),
			}),
			description: 'Compact non-chat status notice conveying read-only guidance or alerts.',
		},
	},
	actions: {
		'composer.clarify': {
			params: z.strictObject({
				refinedPrompt: z.string().min(1).max(600),
			}),
			description: 'Resubmits a clarified prompt selected by the user.',
		},
		'composer.clear': {
			params: z.strictObject({}),
			description: 'Dismisses the active composed view.',
		},
		'proposal.discard': {
			params: z.strictObject({
				proposalId: z.string().min(1).max(128),
			}),
			description: 'Discards the active editable proposal draft.',
		},
		'proposal.submit': {
			params: z.strictObject({
				proposalId: z.string().min(1).max(128),
			}),
			description: 'Submits the active proposal (opening trusted confirmation if destructive).',
		},
		'navigation.open': {
			params: z.strictObject({
				destination: ComposerDestinationSchema,
			}),
			description: 'Navigates to one of the four signed-in destinations.',
		},
	},
});

const componentPropSchemas: ReadonlyMap<string, z.ZodType> = new Map(
	Object.entries(switchboardCatalog.data.components).map(([componentType, definition]) => [
		componentType,
		definition.props,
	]),
);

const actionParamSchemas: ReadonlyMap<string, z.ZodType> = new Map(
	Object.entries(switchboardCatalog.data.actions).map(([actionName, definition]) => [
		actionName,
		definition.params,
	]),
);

const specActionBindingSchema = z.strictObject({
	action: z.string().min(1),
	params: z.record(z.string(), z.unknown()).exactOptional(),
});

const specEventBindingsSchema = z.record(
	z.string(),
	z.union([specActionBindingSchema, z.array(specActionBindingSchema)]),
);

const specElementSchema = z.strictObject({
	type: z.string().min(1),
	props: z.record(z.string(), z.unknown()),
	children: z.array(z.string()).exactOptional(),
	on: specEventBindingsSchema.exactOptional(),
	watch: specEventBindingsSchema.exactOptional(),
});

const specEnvelopeSchema = z.strictObject({
	root: z.string().min(1),
	elements: z.record(z.string(), specElementSchema),
});

type SpecActionBinding = z.infer<typeof specActionBindingSchema>;
type SpecEventBindings = z.infer<typeof specEventBindingsSchema>;

export type SwitchboardSpecValidation =
	| { readonly kind: 'valid'; readonly spec: Spec }
	| { readonly kind: 'rejected'; readonly issues: readonly string[] };

function describeZodIssues(location: string, error: z.ZodError): readonly string[] {
	return error.issues.map((issue) => {
		const issuePath = issue.path.map(String).join('.');
		return `${location}${issuePath.length > 0 ? `.${issuePath}` : ''}: ${issue.message}`;
	});
}

function listBindings(bindings: SpecEventBindings | undefined): readonly {
	readonly eventName: string;
	readonly binding: SpecActionBinding;
}[] {
	if (bindings === undefined) {
		return [];
	}
	return Object.entries(bindings).flatMap(([eventName, bound]) =>
		(Array.isArray(bound) ? bound : [bound]).map((binding) => ({ eventName, binding })),
	);
}

function validateActionBinding(
	componentType: string,
	eventName: string,
	location: string,
	binding: SpecActionBinding,
): readonly string[] {
	const paramSchema = actionParamSchemas.get(binding.action);
	if (paramSchema === undefined) {
		return [`${location}: action "${binding.action}" is not in the Switchboard catalog`];
	}
	if (binding.action === 'proposal.submit') {
		return [
			`${location}: action "proposal.submit" cannot be bound in model-supplied event handlers`,
		];
	}
	if (
		componentType === 'SectionStack' &&
		eventName === 'close' &&
		binding.action !== 'composer.clear'
	) {
		return [`${location}: SectionStack "close" event may only bind "composer.clear"`];
	}
	const parsedParams = paramSchema.safeParse(binding.params ?? {});
	return parsedParams.success ? [] : describeZodIssues(`${location}.params`, parsedParams.error);
}

export function validateSwitchboardSpec(candidate: unknown): SwitchboardSpecValidation {
	const envelope = specEnvelopeSchema.safeParse(candidate);
	if (!envelope.success) {
		return { kind: 'rejected', issues: describeZodIssues('spec', envelope.error) };
	}
	const { root, elements } = envelope.data;
	const issues: string[] = [];
	if (!Object.hasOwn(elements, root)) {
		issues.push(`spec.root: element "${root}" does not exist`);
	}
	for (const [elementKey, element] of Object.entries(elements)) {
		const location = `spec.elements.${elementKey}`;
		const propSchema = componentPropSchemas.get(element.type);
		if (propSchema === undefined) {
			issues.push(
				`${location}.type: component "${element.type}" is not in the Switchboard catalog`,
			);
		} else {
			const parsedProps = propSchema.safeParse(element.props);
			if (!parsedProps.success) {
				issues.push(...describeZodIssues(`${location}.props`, parsedProps.error));
			}
		}
		for (const childKey of element.children ?? []) {
			if (!Object.hasOwn(elements, childKey)) {
				issues.push(`${location}.children: element "${childKey}" does not exist`);
			}
		}
		for (const { eventName, binding } of listBindings(element.on)) {
			issues.push(
				...validateActionBinding(element.type, eventName, `${location}.on.${eventName}`, binding),
			);
		}
		for (const { eventName, binding } of listBindings(element.watch)) {
			issues.push(
				...validateActionBinding(
					element.type,
					eventName,
					`${location}.watch.${eventName}`,
					binding,
				),
			);
		}
	}
	if (issues.length > 0) {
		return { kind: 'rejected', issues };
	}
	return { kind: 'valid', spec: { root, elements } };
}
