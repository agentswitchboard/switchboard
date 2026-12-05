import {
	ClarifyChoicesSectionSchema,
	createSwitchboardViewStreamAssembler,
	normalizeProviderEnvelopeToComposedView,
	normalizeProviderProposalToSection,
	SwitchboardReadOnlySectionSchema,
	SwitchboardStreamRootFrameSchema,
	validateSwitchboardComposedView,
	type ClarifyChoicesSection,
	type EditableProposalSection,
	type SwitchboardComposedView,
	type SwitchboardReadOnlySection,
	type SwitchboardStreamFrame,
	type SwitchboardStreamRootFrame,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import { checkJsonObjectKeysAndDepth } from '@agent-collaboration/switchboard-genui';
import { z } from 'zod';

z.config({ jitless: true });

export type UpstreamErrorCode =
	| 'upstream-http-error'
	| 'upstream-empty'
	| 'upstream-incomplete'
	| 'prose-rejected'
	| 'invalid-json'
	| 'budget-exceeded'
	| 'view-rejected';

export interface UpstreamComposeFailure {
	readonly ok: false;
	readonly status: number;
	readonly code: UpstreamErrorCode;
	readonly message: string;
	readonly issues?: readonly string[];
}

export type EmitterFinishResult =
	| {
			readonly ok: true;
			readonly lines: readonly string[];
			readonly view: SwitchboardComposedView;
	  }
	| UpstreamComposeFailure;

export function makeComposeFailure(
	code: UpstreamErrorCode,
	message: string,
	issues?: readonly string[],
): UpstreamComposeFailure {
	return {
		ok: false,
		status: 502,
		code,
		message,
		...(issues === undefined ? {} : { issues }),
	};
}

export function areCanonicalValuesEqual(left: unknown, right: unknown): boolean {
	if (left === right) return true;
	if (typeof left !== typeof right || left === null || right === null) return false;
	if (Array.isArray(left)) {
		if (!Array.isArray(right) || left.length !== right.length) return false;
		return left.every((item, index) => areCanonicalValuesEqual(item, right[index]));
	}
	if (typeof left === 'object' && typeof right === 'object') {
		const leftEntries = Object.entries(left);
		const rightEntries = Object.entries(right);
		if (leftEntries.length !== rightEntries.length) return false;
		const rightMap = new Map(rightEntries);
		return leftEntries.every(
			([key, value]) => rightMap.has(key) && areCanonicalValuesEqual(value, rightMap.get(key)),
		);
	}
	return false;
}

export interface EmitterFrameFlusher {
	readonly hasTopLevelField: (key: string) => boolean;
	readonly hasSectionsSeen: () => boolean;
	readonly markSectionsStarted: () => void;
	readonly markSectionsFinished: (outLines: string[]) => UpstreamComposeFailure | null;
	readonly handleCompletedSectionJson: (
		rawSlice: string,
		outLines: string[],
	) => UpstreamComposeFailure | null;
	readonly handleCompletedTopLevelValue: (
		key: string,
		rawSlice: string,
		outLines: string[],
	) => UpstreamComposeFailure | null;
	readonly finalizeDocument: (trimmedJson: string) => EmitterFinishResult;
	readonly hasEmittedFrames: () => boolean;
}

/**
 * Validates provider envelope fields as they arrive, enforces canonical wire order
 * (`root` -> `section`* -> `escalate`? -> `done`), and verifies canonical equality
 * between the assembled frames and full-document normalization before emitting `done`.
 */
export function createEmitterFrameFlusher(options: {
	readonly maxNestingDepth: number;
	readonly maxQueuedFrames: number;
}): EmitterFrameFlusher {
	const { maxNestingDepth, maxQueuedFrames } = options;
	const assembler = createSwitchboardViewStreamAssembler();

	const topLevelFields = new Map<string, unknown>();
	const queuedReadOnlySections: SwitchboardReadOnlySection[] = [];
	let queuedClarify: ClarifyChoicesSection | null = null;
	let queuedProposal: EditableProposalSection | null = null;
	let sectionsSeen = false;
	let sectionsFinished = false;
	let rootEmitted = false;
	let emittedCount = 0;

	const emitFrame = (
		frame: SwitchboardStreamFrame,
		outLines: string[],
	): UpstreamComposeFailure | null => {
		const applied = assembler.applyFrame(frame);
		if (!applied.ok) {
			return makeComposeFailure('view-rejected', applied.error.message, applied.error.issues);
		}
		outLines.push(JSON.stringify(frame));
		emittedCount += 1;
		return null;
	};

	const tryFlushReadyFrames = (outLines: string[]): UpstreamComposeFailure | null => {
		if (!rootEmitted) {
			const mode = topLevelFields.get('mode');
			const title = topLevelFields.get('title');
			const subtitle = topLevelFields.get('subtitle');
			if (mode === undefined || title === undefined || subtitle === undefined) {
				return null;
			}
			const isDrawer = mode === 'detail-drawer';
			if (isDrawer && !topLevelFields.has('drawerSize')) {
				return null;
			}
			const parsedRoot = SwitchboardStreamRootFrameSchema.safeParse({
				type: 'root' as const,
				mode,
				title,
				subtitle,
				size: isDrawer ? topLevelFields.get('drawerSize') : null,
			});
			if (!parsedRoot.success) {
				return makeComposeFailure(
					'view-rejected',
					'Root header fields failed Switchboard view schema validation.',
					parsedRoot.error.issues.map((issue) => issue.message),
				);
			}
			const rootFrame: SwitchboardStreamRootFrame = parsedRoot.data;
			const rootErr = emitFrame(rootFrame, outLines);
			if (rootErr !== null) return rootErr;
			rootEmitted = true;
		}

		const mode = topLevelFields.get('mode');

		while (queuedReadOnlySections.length > 0) {
			const nextSection = queuedReadOnlySections.shift();
			if (nextSection !== undefined) {
				const err = emitFrame({ type: 'section', section: nextSection }, outLines);
				if (err !== null) return err;
			}
		}

		if (queuedClarify !== null) {
			const clarifySection = queuedClarify;
			queuedClarify = null;
			const err = emitFrame({ type: 'section', section: clarifySection }, outLines);
			if (err !== null) return err;
		}

		if (queuedProposal !== null) {
			if (mode === 'propose') {
				const proposalSection = queuedProposal;
				queuedProposal = null;
				const err = emitFrame({ type: 'section', section: proposalSection }, outLines);
				if (err !== null) return err;
			} else if (mode === 'detail-drawer') {
				if (sectionsFinished) {
					const escalateSection = queuedProposal;
					queuedProposal = null;
					const err = emitFrame({ type: 'escalate', proposal: escalateSection }, outLines);
					if (err !== null) return err;
				}
			} else {
				return makeComposeFailure(
					'view-rejected',
					`Non-null proposal is not allowed in "${String(mode)}" mode.`,
				);
			}
		}

		return null;
	};

	const guardNestedSlice = (rawSlice: string): UpstreamComposeFailure | null => {
		const check = checkJsonObjectKeysAndDepth(rawSlice, maxNestingDepth);
		if (check.ok) return null;
		if (check.reason === 'depth-exceeded') {
			return makeComposeFailure(
				'budget-exceeded',
				`Upstream JSON exceeded maximum nesting depth of ${String(check.maxDepth)}.`,
			);
		}
		if (check.reason === 'duplicate-key') {
			return makeComposeFailure(
				'view-rejected',
				`Upstream JSON contained duplicate key "${check.key}".`,
			);
		}
		return makeComposeFailure('invalid-json', check.message);
	};

	return {
		hasTopLevelField: (key: string): boolean => topLevelFields.has(key),
		hasSectionsSeen: (): boolean => sectionsSeen,
		markSectionsStarted: (): void => {
			sectionsSeen = true;
		},
		markSectionsFinished: (outLines: string[]): UpstreamComposeFailure | null => {
			sectionsFinished = true;
			return tryFlushReadyFrames(outLines);
		},

		handleCompletedSectionJson: (
			rawSlice: string,
			outLines: string[],
		): UpstreamComposeFailure | null => {
			const guardErr = guardNestedSlice(rawSlice);
			if (guardErr !== null) return guardErr;
			let parsed: unknown;
			try {
				parsed = JSON.parse(rawSlice);
			} catch {
				return makeComposeFailure('invalid-json', 'Streamed section object is not valid JSON.');
			}
			const validated = SwitchboardReadOnlySectionSchema.safeParse(parsed);
			if (!validated.success) {
				return makeComposeFailure(
					'view-rejected',
					'Streamed section failed Switchboard read-only section validation.',
					validated.error.issues.map((issue) => issue.message),
				);
			}
			if (queuedReadOnlySections.length >= maxQueuedFrames) {
				return makeComposeFailure(
					'budget-exceeded',
					`Exceeded maximum queued section budget of ${String(maxQueuedFrames)}.`,
				);
			}
			queuedReadOnlySections.push(validated.data);
			return tryFlushReadyFrames(outLines);
		},

		handleCompletedTopLevelValue: (
			key: string,
			rawSlice: string,
			outLines: string[],
		): UpstreamComposeFailure | null => {
			const guardErr = guardNestedSlice(rawSlice);
			if (guardErr !== null) return guardErr;
			let parsed: unknown;
			try {
				parsed = JSON.parse(rawSlice);
			} catch {
				return makeComposeFailure('invalid-json', `Top-level field "${key}" is not valid JSON.`);
			}
			topLevelFields.set(key, parsed);

			if (key === 'clarify' && parsed !== null) {
				const validated = ClarifyChoicesSectionSchema.safeParse(parsed);
				if (!validated.success) {
					return makeComposeFailure(
						'view-rejected',
						'Top-level "clarify" section failed Switchboard catalog validation.',
						validated.error.issues.map((issue) => issue.message),
					);
				}
				queuedClarify = validated.data;
			} else if (key === 'proposal' && parsed !== null) {
				const normalized = normalizeProviderProposalToSection(parsed);
				if (normalized.kind === 'rejected') {
					return makeComposeFailure(
						'view-rejected',
						'Top-level "proposal" failed Switchboard proposal validation.',
						normalized.issues,
					);
				}
				queuedProposal = normalized.section;
			}

			return tryFlushReadyFrames(outLines);
		},

		finalizeDocument: (trimmedJson: string): EmitterFinishResult => {
			if (trimmedJson.length === 0) {
				return makeComposeFailure('upstream-empty', 'Upstream LLM returned an empty response.');
			}
			if (!trimmedJson.startsWith('{')) {
				return makeComposeFailure(
					'prose-rejected',
					'Upstream LLM output must be a single JSON object with zero prose.',
				);
			}
			const fullGuard = guardNestedSlice(trimmedJson);
			if (fullGuard !== null) return fullGuard;

			let parsedFull: unknown;
			try {
				parsedFull = JSON.parse(trimmedJson);
			} catch {
				return makeComposeFailure(
					'invalid-json',
					'Upstream LLM response ended with malformed or truncated JSON.',
				);
			}
			const canonical = normalizeProviderEnvelopeToComposedView(parsedFull);
			if (canonical.kind === 'rejected') {
				return makeComposeFailure(
					'view-rejected',
					'Upstream LLM response failed Switchboard composed view validation.',
					canonical.issues,
				);
			}

			const outLines: string[] = [];
			const flushErr = tryFlushReadyFrames(outLines);
			if (flushErr !== null) return flushErr;
			if (!rootEmitted) {
				return makeComposeFailure(
					'view-rejected',
					'Stream ended without emitting a valid Switchboard root header.',
				);
			}
			const doneErr = emitFrame({ type: 'done' }, outLines);
			if (doneErr !== null) return doneErr;

			const assembledValidation = validateSwitchboardComposedView(assembler.buildFinalCandidate());
			if (assembledValidation.kind === 'rejected') {
				return makeComposeFailure(
					'view-rejected',
					'Assembled stream frames did not match the validated Switchboard view.',
					assembledValidation.issues,
				);
			}
			if (!areCanonicalValuesEqual(assembledValidation.view, canonical.view)) {
				return makeComposeFailure(
					'view-rejected',
					'Assembled stream frames diverged from canonical parsed upstream object.',
				);
			}
			return { ok: true, lines: outLines, view: assembledValidation.view };
		},

		hasEmittedFrames: (): boolean => emittedCount > 0,
	};
}
