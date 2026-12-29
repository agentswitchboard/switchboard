import { ShieldAlertIcon, TerminalIcon } from 'lucide-react';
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
} from './approval-schema';
import { LiteralText } from './literal-text';
import { ProviderRequestCardFrame } from './provider-request-card-frame';
import { useApprovalConfirmation } from './use-approval-confirmation';
import { visibleLiteralText } from './visible-literal-text';

type ProviderApprovalRecord = Extract<ApprovalRequestRecord, { readonly kind: 'providerApproval' }>;

export interface ProviderApprovalCardProps extends ApprovalDetailsInteraction {
	readonly request: ProviderApprovalRecord;
	readonly onSelectOption: (requestId: string, optionId: number, effect: OptionEffect) => void;
	/** True while a decision for this request is in flight: every action is disabled. */
	readonly busy?: boolean;
	readonly onSelectWorkspace?: (workspaceId: string) => void;
}

/** Where a Mac before 0.1.259 cut each text, counted in Unicode characters. */
const olderVersionLimits = { title: 200, subject: 500, description: 2000 } as const;

/** True when a Mac before 0.1.259 cut the text: it is as long as was allowed and ends in `…`. */
function isShortened(field: keyof typeof olderVersionLimits, text: string): boolean {
	return text.endsWith('…') && Array.from(text).length === olderVersionLimits[field];
}

function ShortenedNote({
	field,
}: {
	readonly field: keyof typeof olderVersionLimits;
}): ReactElement {
	return (
		<p data-sb-shortened={field} className="text-xs text-faint-foreground">
			Shortened by an older version
		</p>
	);
}

/** An approval in the form that Macs before 0.1.259 send: a title and up to two texts. */
export function ProviderApprovalCard(props: ProviderApprovalCardProps): ReactElement {
	const { request } = props;
	const { description, options, subject, title } = request.offer;
	const pane = props.surface === 'pane';
	const terminal = isTerminalApprovalStatus(request.status);
	const confirmation = useApprovalConfirmation({
		requestId: request.requestId,
		isDecided: terminal,
		decidedAction: request.chosenOptionId,
		collapseDelayMs: props.collapseDelayMs,
	});
	const contentKey = useMemo(
		() => JSON.stringify([request.requestId, request.offer]),
		[request.requestId, request.offer],
	);
	const choice = useApprovalOptionChoice({
		requestId: request.requestId,
		contentKey,
		options,
		locked: terminal || props.busy === true,
		confirmation,
		onSelectOption: props.onSelectOption,
	});
	const settled = terminal && confirmation.confirmedAction === undefined;
	return (
		<>
			<ProviderRequestCardFrame
				{...props}
				waiting={{ heading: 'Tool Approval', Icon: ShieldAlertIcon }}
				summary={visibleLiteralText(title)}
				collapsePhase={confirmation.collapsePhase}
				chosenOption={options.find((option) => option.id === request.chosenOptionId)}
				onCardKeyDown={choice.onCardKeyDown}
				actions={settled ? null : <ApprovalOptionButtons choice={choice} pane={pane} />}
			>
				<div className="flex flex-col gap-1.5">
					<LiteralText place="approval-title" text={title} look="title" />
					{isShortened('title', title) ? <ShortenedNote field="title" /> : null}
					{props.metaLine}
					{terminal ? null : <AllowLockedHint choice={choice} />}
					{description === undefined ? null : (
						<>
							<LiteralText place="approval-description" text={description} look="command" />
							{isShortened('description', description) ? (
								<ShortenedNote field="description" />
							) : null}
						</>
					)}
				</div>
				{subject === undefined ? null : (
					<div className="flex flex-col divide-y divide-border-subtle rounded-lg border border-border-subtle bg-input text-xs">
						<div className="flex items-center gap-2 px-3.5 py-2 text-faint-foreground">
							<TerminalIcon className="size-3.5 shrink-0" aria-hidden="true" />
							<span>Target</span>
						</div>
						<pre
							data-sb-approval-command=""
							className="m-0 min-w-0 px-3.5 py-2.5 text-left font-mono text-xs whitespace-pre-wrap break-all text-foreground"
						>
							{visibleLiteralText(subject)}
						</pre>
						{isShortened('subject', subject) ? (
							<div className="px-3.5 py-2">
								<ShortenedNote field="subject" />
							</div>
						) : null}
					</div>
				)}
				<ApprovalOptionScopes choice={choice} pane={pane} />
				{terminal ? null : <RequestEnd requestId={request.requestId} choice={choice} />}
			</ProviderRequestCardFrame>
			<LastingAllowDialog
				choice={choice}
				title={title}
				details={[{ label: 'Command', value: subject ?? title, mono: true }]}
			/>
		</>
	);
}
