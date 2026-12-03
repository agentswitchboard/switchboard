import { switchboardCatalog } from '@agent-collaboration/switchboard-auth-ui/catalog';
import {
	createValidatedJsonlStreamCompiler,
	parseStrictJsonPatchLine,
	type StrictJsonPatchLine,
	type ValidatedJsonlStreamCompiler,
} from '@agent-collaboration/switchboard-genui';
import { z } from 'zod';

z.config({ jitless: true });

export type UpstreamErrorCode =
	| 'upstream-http-error'
	| 'upstream-empty'
	| 'prose-rejected'
	| 'invalid-patch'
	| 'spec-rejected';

export interface UpstreamComposeFailure {
	readonly ok: false;
	readonly status: number;
	readonly code: UpstreamErrorCode;
	readonly message: string;
	readonly issues?: readonly string[];
}

const componentPropSchemas: ReadonlyMap<string, z.ZodType> = new Map(
	Object.entries(switchboardCatalog.data.components).map(([type, definition]) => [
		type,
		definition.props,
	]),
);

const actionParamSchemas: ReadonlyMap<string, z.ZodType> = new Map(
	Object.entries(switchboardCatalog.data.actions).map(([name, definition]) => [
		name,
		definition.params,
	]),
);

const actionBindingSchema = z.strictObject({
	action: z.string().min(1),
	params: z.record(z.string(), z.unknown()).exactOptional(),
});

const eventBindingsSchema = z.record(
	z.string(),
	z.union([actionBindingSchema, z.array(actionBindingSchema)]),
);

const elementPatchValueSchema = z.strictObject({
	type: z.string().min(1),
	props: z.record(z.string(), z.unknown()),
	children: z.array(z.string()).exactOptional(),
	on: eventBindingsSchema.exactOptional(),
	watch: eventBindingsSchema.exactOptional(),
});

function decodePointerSegment(segment: string): string {
	return segment.replace(/~1/gu, '/').replace(/~0/gu, '~');
}

function validateElementRecord(candidate: unknown): UpstreamComposeFailure | null {
	const parsedElement = elementPatchValueSchema.safeParse(candidate);
	if (!parsedElement.success) {
		return {
			ok: false,
			status: 502,
			code: 'spec-rejected',
			message: 'Element patch does not match Switchboard element schema.',
			issues: parsedElement.error.issues.map((issue) => issue.message),
		};
	}
	const propSchema = componentPropSchemas.get(parsedElement.data.type);
	if (propSchema === undefined) {
		return {
			ok: false,
			status: 502,
			code: 'spec-rejected',
			message: `Component "${parsedElement.data.type}" is not in the Switchboard catalog.`,
		};
	}
	const parsedProps = propSchema.safeParse(parsedElement.data.props);
	if (!parsedProps.success) {
		return {
			ok: false,
			status: 502,
			code: 'spec-rejected',
			message: `Component "${parsedElement.data.type}" props failed catalog validation.`,
			issues: parsedProps.error.issues.map((issue) => issue.message),
		};
	}
	for (const bindings of [parsedElement.data.on, parsedElement.data.watch]) {
		if (bindings === undefined) {
			continue;
		}
		for (const [eventName, bound] of Object.entries(bindings)) {
			const list = Array.isArray(bound) ? bound : [bound];
			for (const binding of list) {
				const paramSchema = actionParamSchemas.get(binding.action);
				if (paramSchema === undefined) {
					return {
						ok: false,
						status: 502,
						code: 'spec-rejected',
						message: `Action "${binding.action}" is not in the Switchboard catalog.`,
					};
				}
				if (binding.action === 'proposal.submit') {
					return {
						ok: false,
						status: 502,
						code: 'spec-rejected',
						message: 'Action "proposal.submit" cannot be bound in model-supplied event handlers.',
					};
				}
				if (
					parsedElement.data.type === 'SectionStack' &&
					eventName === 'close' &&
					binding.action !== 'composer.clear'
				) {
					return {
						ok: false,
						status: 502,
						code: 'spec-rejected',
						message: 'SectionStack "close" event may only bind "composer.clear".',
					};
				}
				const parsedParams = paramSchema.safeParse(binding.params ?? {});
				if (!parsedParams.success) {
					return {
						ok: false,
						status: 502,
						code: 'spec-rejected',
						message: `Action "${binding.action}" params failed catalog validation.`,
					};
				}
			}
		}
	}
	return null;
}

export function validateElementPatchFrame(
	patch: StrictJsonPatchLine,
): UpstreamComposeFailure | null {
	if (patch.path === '/root' && (patch.op === 'add' || patch.op === 'replace')) {
		if (typeof patch.value !== 'string' || patch.value.length === 0) {
			return {
				ok: false,
				status: 502,
				code: 'spec-rejected',
				message: 'Root patch must specify a non-empty element ID.',
			};
		}
		return null;
	}
	if ((patch.op !== 'add' && patch.op !== 'replace') || !patch.path.startsWith('/elements/')) {
		return null;
	}
	const segments = patch.path.slice('/elements/'.length).split('/');
	if (segments.length !== 1) {
		return null;
	}
	return validateElementRecord(patch.value);
}

function patchPointers(patch: StrictJsonPatchLine): readonly string[] {
	return 'from' in patch ? [patch.path, patch.from] : [patch.path];
}

function pointerTouchesElements(pointer: string): boolean {
	return pointer === '/elements' || pointer.startsWith('/elements/');
}

function touchedElementIdsForPatch(
	patch: StrictJsonPatchLine,
	elements: Readonly<Record<string, unknown>>,
): readonly string[] {
	const ids = new Set<string>();
	for (const pointer of patchPointers(patch)) {
		if (pointer === '/elements') {
			for (const id of Object.keys(elements)) {
				ids.add(id);
			}
			continue;
		}
		if (pointer.startsWith('/elements/')) {
			const rawId = pointer.slice('/elements/'.length).split('/')[0];
			if (rawId !== undefined && rawId.length > 0) {
				const decodedId = decodePointerSegment(rawId);
				if (Object.hasOwn(elements, decodedId)) {
					ids.add(decodedId);
				}
			}
		}
	}
	return [...ids];
}

export function applyValidatedPatchLine(
	compiler: ValidatedJsonlStreamCompiler,
	rawLine: string,
):
	| { readonly kind: 'empty' }
	| { readonly kind: 'line'; readonly line: string }
	| UpstreamComposeFailure {
	const parsed = parseStrictJsonPatchLine(rawLine);
	if (parsed.kind === 'empty') {
		return { kind: 'empty' };
	}
	if (parsed.kind === 'error') {
		return {
			ok: false,
			status: 502,
			code: parsed.error.code === 'malformed-json' ? 'prose-rejected' : 'invalid-patch',
			message: parsed.error.message,
			...(parsed.error.issues === undefined ? {} : { issues: parsed.error.issues }),
		};
	}
	const elementFailure = validateElementPatchFrame(parsed.patch);
	if (elementFailure !== null) {
		return elementFailure;
	}

	// Tentatively apply to a cloned compiler state before mutating or emitting so nested
	// `/elements/<id>/*` mutations (including `move`/`copy` touching `from` or `path`) or
	// `/elements` replacements are rejected fail-closed before a single bad frame hits the wire.
	const needsTentativeElementCheck = patchPointers(parsed.patch).some(pointerTouchesElements);
	if (needsTentativeElementCheck) {
		const tentative = createValidatedJsonlStreamCompiler(compiler.getResult());
		const tentativePush = tentative.pushChunk(`${parsed.rawLine}\n`);
		if (!tentativePush.ok) {
			return {
				ok: false,
				status: 502,
				code: 'invalid-patch',
				message: tentativePush.error.message,
				...(tentativePush.error.issues === undefined ? {} : { issues: tentativePush.error.issues }),
			};
		}
		const tentativeElements: unknown = tentativePush.spec.elements;
		if (
			typeof tentativeElements !== 'object' ||
			tentativeElements === null ||
			Array.isArray(tentativeElements)
		) {
			return {
				ok: false,
				status: 502,
				code: 'spec-rejected',
				message: 'Elements map must be an object.',
			};
		}
		const elementsRecord: Readonly<Record<string, unknown>> = Object.fromEntries(
			Object.entries(tentativeElements),
		);
		const touchedIds = touchedElementIdsForPatch(parsed.patch, elementsRecord);
		for (const elementId of touchedIds) {
			const failure = validateElementRecord(elementsRecord[elementId]);
			if (failure !== null) {
				return failure;
			}
		}
	}

	const pushed = compiler.pushChunk(`${parsed.rawLine}\n`);
	if (!pushed.ok) {
		return {
			ok: false,
			status: 502,
			code: 'invalid-patch',
			message: pushed.error.message,
			...(pushed.error.issues === undefined ? {} : { issues: pushed.error.issues }),
		};
	}
	return { kind: 'line', line: parsed.rawLine };
}
