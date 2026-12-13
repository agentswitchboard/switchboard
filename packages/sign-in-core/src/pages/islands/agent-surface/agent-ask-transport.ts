import {
	ComposerTaskRequestSchema,
	SwitchboardTaskStreamFrameSchema,
	type AgentLocationContext,
	type ComposerDestination,
	type ComposerViewerRole,
	type SwitchboardCardKindId,
	type SwitchboardReadOnlySection,
	type DetailDrawerSize,
	type SwitchboardTaskStreamFrame,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import {
	consumeTaskStream,
	type AgentTask,
	type CardDeclarationRegistry,
	type ComposerTimerAdapter,
	type ConsumeTaskStreamResult,
	type IncomingTaskAnswer,
} from '@agent-collaboration/switchboard-genui';

import { publicAgentLocation } from './use-agent-location';

export type AgentAskStreamEvent = SwitchboardTaskStreamFrame;
export type AgentPreview = IncomingTaskAnswer<
	SwitchboardCardKindId,
	ComposerDestination,
	SwitchboardReadOnlySection,
	DetailDrawerSize
>;
export type AgentAnswerResult = ConsumeTaskStreamResult<
	SwitchboardCardKindId,
	ComposerDestination,
	SwitchboardReadOnlySection,
	DetailDrawerSize
>;
export interface AgentAskRequest {
	readonly turnId: string;
	readonly prompt: string;
	readonly organizationId: string;
	readonly turns: readonly { readonly ask: string; readonly replyText: string }[];
	readonly draft: {
		readonly cardKind: string;
		readonly fields: readonly { readonly fieldId: string; readonly value: string }[];
	} | null;
}

export type AgentAskTransport = (
	request: AgentAskRequest,
	signal: AbortSignal,
	onProgress: (preview: AgentPreview) => void,
) => Promise<AgentAnswerResult>;

export function buildAgentAskRequest(task: AgentTask, turnId: string): AgentAskRequest | null {
	const turn = task.turns.find((candidate) => candidate.turnId === turnId);
	if (!turn) return null;
	return {
		turnId,
		prompt: turn.ask,
		organizationId: task.organizationId,
		turns: task.turns
			.flatMap((candidate) =>
				candidate.turnId !== turnId && candidate.reply?.state === 'complete'
					? [{ ask: candidate.ask, replyText: candidate.reply.text }]
					: [],
			)
			.slice(-19),
		draft:
			task.draft === null
				? null
				: {
						cardKind: task.draft.cardKind,
						fields: Object.entries(task.draft.fields).map(([fieldId, field]) => ({
							fieldId,
							value: field.value,
						})),
					},
	};
}

const agentUnavailable = 'The agent is unavailable right now. Try again later.';

function refused(message: string): AgentAnswerResult {
	return { kind: 'interrupted', reason: 'refused', message, partialReplyText: '' };
}

export function createLiveComposeAskTransport(options: {
	readonly location: AgentLocationContext;
	readonly organizationName: string;
	readonly viewerRole: ComposerViewerRole;
	readonly declarations: CardDeclarationRegistry;
	readonly fetchImpl?: typeof fetch;
	readonly timer?: ComposerTimerAdapter;
}): AgentAskTransport {
	return async (request, signal, onProgress): Promise<AgentAnswerResult> => {
		if (signal.aborted) return { kind: 'aborted' };
		try {
			const { draft } = request;
			const declaration = draft === null ? null : options.declarations.get(draft.cardKind);
			if (draft !== null && !declaration) return refused('This card is no longer available.');
			const payload = ComposerTaskRequestSchema.parse({
				submissionId: request.turnId,
				prompt: request.prompt,
				organizationName: options.organizationName.slice(0, 120),
				viewerRole: options.viewerRole,
				location: publicAgentLocation(options.location),
				task: {
					turns: request.turns.slice(-19).map(({ ask, replyText }) => ({ ask, replyText })),
					draft:
						draft === null
							? null
							: {
									cardKind: draft.cardKind,
									fields: draft.fields
										.filter(({ fieldId }) =>
											declaration?.fields.some(
												(field) => field.fieldId === fieldId && !field.secret,
											),
										)
										.map(({ fieldId, value }) => ({ fieldId, value })),
								},
				},
			});
			const response = await (options.fetchImpl ?? fetch)('/api/ui/compose', {
				method: 'POST',
				credentials: 'same-origin',
				headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
				body: JSON.stringify(payload),
				signal,
			});
			if (signal.aborted) return { kind: 'aborted' };
			if (response.status === 429) {
				const wait = response.headers.get('retry-after');
				return {
					kind: 'interrupted',
					reason: 'rate-limited',
					message:
						wait && /^\d+$/u.test(wait)
							? `Too many requests. Try again in ${wait} ${wait === '1' ? 'second' : 'seconds'}.`
							: 'Too many requests. Try again shortly.',
					partialReplyText: '',
				};
			}
			if (response.status === 401) return refused('Sign in to ask Switchboard.');
			if ([502, 503, 504].includes(response.status)) return refused(agentUnavailable);
			if (!response.ok) return refused('Switchboard couldn’t process this request.');
			if (!response.body) return refused('Switchboard couldn’t get a reply. Try again.');
			return await consumeTaskStream({
				stream: response.body,
				frameSchema: SwitchboardTaskStreamFrameSchema,
				signal,
				hasExistingDraft: draft !== null,
				onProgress,
				...(options.timer ? { timer: options.timer } : {}),
			});
		} catch {
			return signal.aborted ? { kind: 'aborted' } : refused(agentUnavailable);
		}
	};
}
