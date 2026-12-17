import {
	normalizeProviderWireDrawerSize,
	normalizeProviderWireProposeCard,
	normalizeProviderWireSection,
	normalizeProviderWireViewAction,
	normalizeProviderWireEnvelope,
	SwitchboardTaskProviderWireEnvelopeSchema,
	type SwitchboardTaskProviderEnvelope,
	type ComposerTaskRequest,
	switchboardCardDeclarationRegistry,
	SwitchboardTaskStreamFrameSchema,
	type SwitchboardTaskStreamFrame,
	type SwitchboardCardKindId,
	type ComposerDestination,
	type SwitchboardSection,
	type DetailDrawerSize,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import {
	checkJsonObjectKeysAndDepth,
	createTaskStreamAssembler,
	DEFAULT_TASK_STREAM_MAX_FRAMES,
} from '@agent-collaboration/switchboard-genui';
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
			readonly view: SwitchboardTaskProviderEnvelope;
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

type Failure = UpstreamComposeFailure | null;

export interface EmitterFrameFlusher {
	readonly acceptValue: (key: string, raw: string, lines: string[]) => Failure;
	readonly acceptReply: (text: string, lines: string[]) => Failure;
	readonly finishArray: (key: string, lines: string[]) => Failure;
	readonly finalizeDocument: (json: string) => EmitterFinishResult;
	readonly hasEmittedFrames: () => boolean;
}

function checkStructure(raw: string, maxDepth: number): Failure {
	const check = checkJsonObjectKeysAndDepth(raw, maxDepth);
	if (check.ok) return null;
	switch (check.reason) {
		case 'duplicate-key':
			return makeComposeFailure('view-rejected', 'Duplicate JSON key.');
		case 'depth-exceeded':
			return makeComposeFailure('budget-exceeded', 'JSON nesting limit exceeded.');
		case 'malformed-json':
			return makeComposeFailure('invalid-json', check.message);
	}
}

function reject(message: string): UpstreamComposeFailure {
	return makeComposeFailure('view-rejected', message);
}

/** Validate complete values before exposing them. Reassemble the wire independently of the provider document. */
export function createEmitterFrameFlusher(options: {
	readonly maxNestingDepth: number;
	readonly maxQueuedFrames: number;
	readonly request?: ComposerTaskRequest;
}): EmitterFrameFlusher {
	const { request, maxNestingDepth, maxQueuedFrames } = options;
	const draft = request?.task.draft ?? null;
	const assembler = createTaskStreamAssembler<
		SwitchboardCardKindId,
		ComposerDestination,
		SwitchboardSection,
		DetailDrawerSize
	>(draft !== null);
	const completed = new Set<string>();
	const pending: SwitchboardTaskStreamFrame[] = [];
	let mode: SwitchboardTaskProviderEnvelope['mode'] | undefined;
	let drawerSize: DetailDrawerSize | null = null;
	let proposal: SwitchboardTaskProviderEnvelope['proposeCard'] = null;
	let emitted = 0;
	let replyLength = 0;

	function emit(frame: SwitchboardTaskStreamFrame, lines: string[]): Failure {
		if (emitted >= DEFAULT_TASK_STREAM_MAX_FRAMES)
			return makeComposeFailure('budget-exceeded', 'Too many task frames.');
		const applied = assembler.applyFrame(frame);
		if (!applied.ok) return reject(applied.error.message);
		lines.push(JSON.stringify(frame));
		emitted += 1;
		return null;
	}

	function flush(lines: string[]): Failure {
		if (
			emitted === 0 &&
			mode !== undefined &&
			(mode !== 'detail-drawer' || completed.has('drawerSize'))
		) {
			const error = emit({ type: 'root', mode, drawerSize }, lines);
			if (error) return error;
		}
		if (emitted > 0) {
			const actionsReady = ['reply', 'proposeCard', 'sections', 'fills'].every((key) =>
				completed.has(key),
			);
			for (const frame of pending.splice(0)) {
				if (
					(frame.type === 'view-action' && !actionsReady) ||
					(frame.type === 'fill' && !completed.has('proposeCard'))
				) {
					pending.push(frame);
					continue;
				}
				const error = emit(frame, lines);
				if (error) return error;
			}
		}
		if (pending.length > maxQueuedFrames)
			return makeComposeFailure('budget-exceeded', 'Too many queued frames.');
		return null;
	}

	function acceptReply(text: string, lines: string[]): Failure {
		replyLength += text.length;
		if (replyLength > 4000) return reject('Reply is too long.');
		if (text.length > 0) pending.push({ type: 'reply', textDelta: text });
		return flush(lines);
	}

	function validateItem(frame: SwitchboardTaskStreamFrame): Failure {
		const location = request?.location;
		const published = (itemId: string, itemKind?: string): boolean =>
			location === undefined ||
			[location.selection, ...location.visibleItems].some(
				(item) => item?.itemId === itemId && (itemKind === undefined || item.itemKind === itemKind),
			) ||
			((itemKind === undefined || itemKind === 'thread') &&
				location.knownThreads.some((thread) => thread.threadId === itemId)) ||
			((itemKind === undefined || itemKind === 'live-agent') &&
				location.knownLiveAgents.some((agent) => agent.actorId === itemId));
		if (frame.type === 'section' && location !== undefined) {
			const { section } = frame;
			if (
				section.kind === 'approvalSummaryList' ||
				section.kind === 'boardInboxList' ||
				section.kind === 'liveAgentsList'
			) {
				const publishedWorkspace = (workspaceId: string): boolean =>
					location.visibleItems.some(
						(item) => item.itemKind === 'workspace' && item.itemId === workspaceId,
					) ||
					location.knownThreads.some((thread) => thread.workspaceId === workspaceId) ||
					location.knownLiveAgents.some((agent) => agent.workspaceId === workspaceId);
				const publishedMachine = (machineId: string): boolean =>
					location.knownLiveAgents.some((agent) => agent.machineId === machineId) ||
					location.visibleItems.some(
						(item) => item.itemKind === 'machine' && item.itemId === machineId,
					);
				if (section.workspaceId !== null && !publishedWorkspace(section.workspaceId))
					return reject('Unknown workspace target.');
				if (
					section.kind === 'liveAgentsList' &&
					section.machineId !== null &&
					!publishedMachine(section.machineId)
				)
					return reject('Unknown machine target.');
			}
		}
		if (frame.type === 'view-action') {
			const { action } = frame;
			if ('itemId' in action && !published(action.itemId, action.itemKind))
				return reject('Unknown view target.');
			if (
				action.kind === 'set-filter' &&
				location !== undefined &&
				location.listFilter?.filterId !== action.filterId
			)
				return reject('Unknown filter.');
		}
		if (frame.type === 'propose-card') {
			if (
				location !== undefined &&
				!location.availableCardKinds.includes(frame.cardKind) &&
				draft?.cardKind !== frame.cardKind
			)
				return reject('Unavailable card.');
			if (frame.targetRef !== null && !published(frame.targetRef))
				return reject('Unknown card target.');
			const declaration = switchboardCardDeclarationRegistry.get(frame.cardKind);
			if (
				!declaration ||
				(frame.preparedActionId !== null &&
					!declaration.actions.some((action) => action.actionId === frame.preparedActionId))
			)
				return reject('Unknown card action.');
		}
		if (frame.type === 'fill') {
			const kind = draft?.cardKind ?? proposal?.cardKind;
			if (!kind) return reject('A card must precede its fills.');
			const field = switchboardCardDeclarationRegistry
				.get(kind)
				?.fields.find((candidate) => candidate.fieldId === frame.fieldId);
			if (!field || field.secret || !field.valueSchema.safeParse(frame.value).success)
				return reject('Undeclared or invalid fill.');
			if (
				(frame.fieldId === 'passkeyId' || frame.fieldId === 'requestId') &&
				!published(frame.value)
			)
				return reject('Unknown item.');
		}
		return null;
	}

	function acceptValue(key: string, raw: string, lines: string[]): Failure {
		const guard = checkStructure(raw, maxNestingDepth);
		if (guard) return guard;
		let value: unknown;
		try {
			value = JSON.parse(raw);
		} catch {
			return makeComposeFailure('invalid-json', 'Malformed task answer field.');
		}
		const schema = SwitchboardTaskProviderWireEnvelopeSchema.shape;
		if (key === 'mode') {
			const parsed = schema.mode.safeParse(value);
			if (!parsed.success) return reject('Invalid answer mode.');
			mode = parsed.data;
		} else if (key === 'drawerSize') {
			const parsed = normalizeProviderWireDrawerSize(value);
			if (!parsed.success) return reject('Invalid drawer size.');
			drawerSize = parsed.data;
		} else if (key === 'reply') {
			if (typeof value !== 'string' || value.length !== replyLength)
				return reject('Invalid reply.');
		} else if (key === 'proposeCard') {
			const parsed = normalizeProviderWireProposeCard(value);
			if (!parsed.success) return reject('Invalid card.');
			proposal = parsed.data;
			if (proposal !== null) {
				const frame = { type: 'propose-card', ...proposal } as const;
				const error = validateItem(frame);
				if (error) return error;
				pending.unshift(frame);
			}
		} else {
			let candidate: unknown;
			if (key === 'fills') {
				const fill = schema.fills.element.safeParse(value);
				if (!fill.success) return reject('Invalid task fill.');
				candidate = { type: 'fill', ...fill.data };
			} else if (key === 'sections') {
				const section = normalizeProviderWireSection(value);
				if (!section.success) return reject('Invalid task array entry.');
				candidate = { type: 'section', section: section.data };
			} else {
				const action = normalizeProviderWireViewAction(value);
				if (!action.success) return reject('Invalid task array entry.');
				candidate = { type: 'view-action', action: action.data };
			}
			const parsed = SwitchboardTaskStreamFrameSchema.safeParse(candidate);
			if (!parsed.success) return reject('Invalid task array entry.');
			const error = validateItem(parsed.data);
			if (error) return error;
			pending.push(parsed.data);
			return flush(lines);
		}
		completed.add(key);
		return flush(lines);
	}

	function finalizeDocument(json: string): EmitterFinishResult {
		if (!json) return makeComposeFailure('upstream-empty', 'Empty task answer.');
		const guard = checkStructure(json, maxNestingDepth);
		if (guard) return guard;
		let value: unknown;
		try {
			value = JSON.parse(json);
		} catch {
			return makeComposeFailure('invalid-json', 'Truncated task answer.');
		}
		const parsed = normalizeProviderWireEnvelope(value);
		if (!parsed.success || pending.length > 0) return reject('Incomplete or invalid task answer.');
		const lines: string[] = [];
		const error = emit({ type: 'done' }, lines);
		if (error) return error;
		const answer = assembler.completedAnswer();
		if (
			!answer ||
			!areCanonicalValuesEqual(parsed.data, {
				mode: answer.mode,
				drawerSize: answer.drawerSize,
				reply: answer.replyText,
				proposeCard: answer.proposedCard,
				fills: answer.fills,
				sections: answer.sections,
				viewActions: answer.viewActions,
			})
		)
			return reject('Streamed frames differ from the complete answer.');
		return { ok: true, lines, view: parsed.data };
	}
	return {
		acceptValue,
		acceptReply,
		finishArray(key, lines) {
			completed.add(key);
			return flush(lines);
		},
		finalizeDocument,
		hasEmittedFrames: () => emitted > 0,
	};
}
