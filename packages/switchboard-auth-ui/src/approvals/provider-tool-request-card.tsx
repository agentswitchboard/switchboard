import { WrenchIcon } from 'lucide-react';
import { useMemo, type ReactElement } from 'react';

import type { ApprovalDetailsInteraction } from './approval-card-details';
import {
	AllowLockedHint,
	ApprovalOptionButtons,
	ApprovalOptionScopes,
	LastingAllowDialog,
	RequestEnd,
	useApprovalOptionChoice,
} from './approval-option-actions';
import {
	isTerminalApprovalStatus,
	type ApprovalRequestRecord,
	type OptionEffect,
	type ToolRequestOffer,
} from './approval-schema';
import { LiteralText } from './literal-text';
import { ProviderRequestCardFrame } from './provider-request-card-frame';
import { toolKindPresentation } from './tool-kind-presentation';
import { ToolRequestContents } from './tool-request-contents';
import { readToolInput } from './tool-request-input';
import { useApprovalConfirmation } from './use-approval-confirmation';
import { isBlankLiteralText, visibleLiteralText } from './visible-literal-text';

export interface ProviderToolRequestCardProps extends ApprovalDetailsInteraction {
	readonly request: Extract<ApprovalRequestRecord, { readonly kind: 'providerToolRequest' }>;
	readonly onSelectOption: (requestId: string, optionId: number, effect: OptionEffect) => void;
	/** True while a decision for this request is in flight: every action is disabled. */
	readonly busy?: boolean;
	readonly onSelectWorkspace?: (workspaceId: string) => void;
}

/** What a lasting permission is for: the tool and the first value of its input, in full. */
function lastingAllowDetails(
	offer: ToolRequestOffer,
): readonly { readonly label: string; readonly value: string; readonly mono: true }[] {
	const tool =
		offer.tool === null ? [] : [{ label: 'Tool', value: offer.tool, mono: true as const }];
	if (offer.input.kind === 'notReported') return tool;
	const content = readToolInput(offer.input.json);
	const [first] = content.kind === 'members' ? content.members : [];
	if (first === undefined)
		return [...tool, { label: 'Input', value: offer.input.json, mono: true }];
	return [
		...tool,
		{
			// The name is the agent's too: said to be input, it cannot pass for a line of the dialog.
			label: isBlankLiteralText(first.name) ? 'Input' : `Input · ${first.name}`,
			value: first.value.kind === 'string' ? first.value.text : first.value.raw,
			mono: true,
		},
	];
}

/** An agent's request to use a tool, shown whole. */
export function ProviderToolRequestCard(props: ProviderToolRequestCardProps): ReactElement {
	const { request } = props;
	const { offer } = request;
	const pane = props.surface === 'pane';
	const terminal = isTerminalApprovalStatus(request.status);
	const confirmation = useApprovalConfirmation({
		requestId: request.requestId,
		isDecided: terminal,
		decidedAction: request.chosenOptionId,
		collapseDelayMs: props.collapseDelayMs,
	});
	const contentKey = useMemo(
		() => JSON.stringify([request.requestId, offer]),
		[request.requestId, offer],
	);
	const choice = useApprovalOptionChoice({
		requestId: request.requestId,
		contentKey,
		options: offer.options,
		locked: terminal || props.busy === true,
		confirmation,
		onSelectOption: props.onSelectOption,
	});
	const settled = terminal && confirmation.confirmedAction === undefined;
	return (
		<>
			<ProviderRequestCardFrame
				{...props}
				waiting={toolKindPresentation[offer.kind]}
				summary={
					!isBlankLiteralText(offer.title)
						? visibleLiteralText(offer.title)
						: offer.tool !== null && !isBlankLiteralText(offer.tool)
							? visibleLiteralText(offer.tool)
							: 'Tool request'
				}
				collapsePhase={confirmation.collapsePhase}
				chosenOption={offer.options.find((option) => option.id === request.chosenOptionId)}
				onCardKeyDown={choice.onCardKeyDown}
				actions={settled ? null : <ApprovalOptionButtons choice={choice} pane={pane} />}
			>
				<div className="flex min-w-0 flex-col gap-1.5">
					<LiteralText
						place="approval-title"
						text={offer.title}
						look="title"
						blankNotes={{ empty: '(blank title)', blank: '(blank title)' }}
					/>
					{offer.tool === null ? null : (
						<div className="flex min-w-0 items-baseline gap-1.5 text-muted-foreground">
							<WrenchIcon className="size-3 shrink-0" aria-hidden="true" />
							<span className="sr-only">Tool</span>
							<LiteralText
								place="tool-name"
								text={offer.tool}
								look="name"
								blankNotes={{ empty: '(empty tool name)', blank: '(blank tool name)' }}
							/>
						</div>
					)}
					{props.metaLine}
					{terminal ? null : <AllowLockedHint choice={choice} />}
				</div>
				<ToolRequestContents offer={offer} contentKey={contentKey} />
				<ApprovalOptionScopes choice={choice} pane={pane} />
				{terminal ? null : <RequestEnd requestId={request.requestId} choice={choice} />}
			</ProviderRequestCardFrame>
			<LastingAllowDialog
				choice={choice}
				title={offer.title}
				details={choice.pendingLastingAllow === null ? [] : lastingAllowDetails(offer)}
			/>
		</>
	);
}
