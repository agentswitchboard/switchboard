import { defineCatalog, type Spec } from '@json-render/core';
import { schema } from '@json-render/react';
import { z } from 'zod';

z.config({ jitless: true });

export const DestinationSchema = z.enum([
	'approvals',
	'workspaces',
	'machines',
	'people',
	'security',
]);

export type SwitchboardDestination = z.infer<typeof DestinationSchema>;

export const ProposalPayloadSchema = z.discriminatedUnion('proposalKind', [
	z.object({
		proposalKind: z.literal('createWorkspace'),
		name: z.string().max(120),
		description: z.string().max(500),
	}),
	z.object({
		proposalKind: z.literal('revokeMachine'),
		enrollmentId: z.string().min(1).max(128),
	}),
	z.object({
		proposalKind: z.literal('removePasskey'),
		passkeyId: z.string().min(1).max(256),
	}),
]);

export type SwitchboardProposalPayload = z.infer<typeof ProposalPayloadSchema>;

/**
 * Closed Switchboard @json-render catalog (Zod v4 jitless). Props and params are strict objects:
 * an unknown key is a rejection, not something silently dropped (E2).
 */
export const switchboardCatalog = defineCatalog(schema, {
	components: {
		SectionStack: {
			props: z.strictObject({
				badgeLabel: z.string(),
				badgeTone: z.enum(['positive', 'warning', 'destructive', 'accent', 'composer', 'neutral']),
				title: z.string(),
				subtitle: z.string().optional(),
			}),
			slots: ['default'],
		},
		ClarifyChoices: {
			props: z.strictObject({
				question: z.string(),
				choices: z
					.array(
						z.strictObject({
							id: z.string(),
							label: z.string(),
							tone: z.enum(['secondary', 'destructive']).optional(),
						}),
					)
					.min(2)
					.max(4),
			}),
		},
		EditableWorkspaceProposal: {
			props: z.strictObject({
				proposalId: z.string(),
				organizationName: z.string(),
				initialName: z.string().max(120),
				initialDescription: z.string().max(500),
				confirmLabel: z.string().max(60),
			}),
		},
		StatusNotice: {
			props: z.strictObject({
				tone: z.enum(['info', 'warning', 'destructive']),
				title: z.string(),
				detail: z.string(),
			}),
		},
	},
	actions: {
		'composer.clarify': {
			params: z.strictObject({
				choiceId: z.string(),
			}),
		},
		'composer.clear': {
			params: z.strictObject({}),
		},
		'proposal.discard': {
			params: z.strictObject({
				proposalId: z.string(),
			}),
		},
		'proposal.submitWorkspace': {
			params: z.strictObject({
				proposalId: z.string(),
				name: z.string(),
				description: z.string(),
			}),
		},
		'navigation.open': {
			params: z.strictObject({
				destination: DestinationSchema,
			}),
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

/**
 * One event binding. Only literal `params` are accepted; confirm dialogs, success/error chains and
 * other binding fields are outside the closed catalog and fail validation.
 */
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

/** Result of checking a composed spec against the closed catalog before it mounts. */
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

function validateActionBinding(location: string, binding: SpecActionBinding): readonly string[] {
	const paramSchema = actionParamSchemas.get(binding.action);
	if (paramSchema === undefined) {
		return [`${location}: action "${binding.action}" is not in the Switchboard catalog`];
	}
	const parsedParams = paramSchema.safeParse(binding.params ?? {});
	return parsedParams.success ? [] : describeZodIssues(`${location}.params`, parsedParams.error);
}

/**
 * Validates a composed spec before `<Renderer>` mounts it (E2): the root and every child exist,
 * every element is a catalog component whose props pass that component's strict schema, and every
 * `on`/`watch` binding names a catalog action with valid params. `@json-render` itself checks
 * none of these per element, so an unvalidated spec must never reach the renderer.
 */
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
			issues.push(...validateActionBinding(`${location}.on.${eventName}`, binding));
		}
		for (const { eventName, binding } of listBindings(element.watch)) {
			issues.push(...validateActionBinding(`${location}.watch.${eventName}`, binding));
		}
	}
	if (issues.length > 0) {
		return { kind: 'rejected', issues };
	}
	return { kind: 'valid', spec: { root, elements } };
}
