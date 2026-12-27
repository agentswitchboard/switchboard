import { ConfirmActionButton } from '@agent-collaboration/switchboard-ui/ui/confirm-action-button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@agent-collaboration/switchboard-ui/ui/deferred-dropdown-menu';
import {
	DestructiveConfirmDialog,
	type DestructiveConfirmDialogMetadataRow,
} from '@agent-collaboration/switchboard-ui/ui/destructive-confirm-dialog';
import {
	CheckIcon,
	ChevronDownIcon,
	ClockIcon,
	ShieldAlertIcon,
	SquareIcon,
	XIcon,
} from 'lucide-react';
import {
	useId,
	useState,
	type KeyboardEvent,
	type ReactElement,
	type ReactNode,
	type RefCallback,
} from 'react';

import { OptionLifetimeBadge, OptionLifetimeWarningBadge } from './approval-request-badges';
import {
	formatOptionLifetime,
	type OfferedOption,
	type OptionEffect,
	type OptionLifetime,
	type RetainedOptionStorage,
} from './approval-schema';
import type { useApprovalConfirmation } from './use-approval-confirmation';
import { useRequestEndSight, type RequestEndSight } from './use-request-end-sight';
import { visibleLiteralText } from './visible-literal-text';

/** The offered options as the action row places them. */
interface OptionArrangement {
	readonly primaryAllow: OfferedOption | undefined;
	readonly timedAllow: OfferedOption | undefined;
	readonly extraAllows: readonly OfferedOption[];
	readonly decline: OfferedOption | undefined;
	readonly abort: OfferedOption | undefined;
}

function arrangeOptions(options: readonly OfferedOption[]): OptionArrangement {
	const allowOptions = options.filter((option) => option.effect === 'allow');
	const primaryAllow =
		allowOptions.find((option) => option.lasts.kind === 'thisRequest') ?? allowOptions[0];
	const timedAllow = allowOptions.find(
		(option) => option.id !== primaryAllow?.id && option.lasts.kind === 'forDuration',
	);
	return {
		primaryAllow,
		timedAllow,
		extraAllows: allowOptions.filter(
			(option) => option.id !== primaryAllow?.id && option.id !== timedAllow?.id,
		),
		decline: options.find((option) => option.effect === 'decline'),
		abort: options.find((option) => option.effect === 'abort'),
	};
}

interface PendingLastingAllow {
	readonly contentKey: string;
	readonly optionId: number;
	readonly kept: RetainedOptionStorage;
}

export interface ApprovalOptionChoice {
	readonly arrangement: OptionArrangement;
	readonly confirmation: ReturnType<typeof useApprovalConfirmation<number>>;
	readonly locked: boolean;
	readonly endSight: RequestEndSight;
	/** Attach to the element that ends the request. */
	readonly watchEnd: RefCallback<HTMLElement>;
	readonly hintId: string;
	readonly choose: (option: OfferedOption) => void;
	readonly pendingLastingAllow: PendingLastingAllow | null;
	readonly settleLastingAllow: (confirmed: boolean) => void;
	/** Digits 1 to 9 choose the option of that number while the focus is inside the card. */
	readonly onCardKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}

/**
 * How a person chooses one of an approval's options, by button or by key. Every way to allow stays
 * shut until the end of the request was in view; declining and aborting never wait for it.
 */
export function useApprovalOptionChoice(props: {
	readonly requestId: string;
	/** Names the request and everything it shows; a new key locks Allow again. */
	readonly contentKey: string;
	readonly options: readonly OfferedOption[];
	readonly locked: boolean;
	readonly confirmation: ReturnType<typeof useApprovalConfirmation<number>>;
	readonly onSelectOption: (requestId: string, optionId: number, effect: OptionEffect) => void;
}): ApprovalOptionChoice {
	const { confirmation, contentKey, locked } = props;
	const { sight, watchEnd } = useRequestEndSight(contentKey);
	const hintId = useId();
	const [pendingLastingAllow, setPendingLastingAllow] = useState<PendingLastingAllow | null>(null);
	const arrangement = arrangeOptions(props.options);
	if (pendingLastingAllow !== null && (locked || pendingLastingAllow.contentKey !== contentKey))
		setPendingLastingAllow(null);

	function submit(option: OfferedOption): void {
		confirmation.selectAction(option.id);
		props.onSelectOption(props.requestId, option.id, option.effect);
	}
	function choose(option: OfferedOption): void {
		if (locked) return;
		if (option.effect === 'allow') {
			if (sight === 'unseen') return;
			if (option.lasts.kind === 'keptUntilChanged') {
				setPendingLastingAllow({ contentKey, optionId: option.id, kept: option.lasts.kept });
				return;
			}
		}
		submit(option);
	}
	return {
		arrangement,
		confirmation,
		locked,
		endSight: sight,
		watchEnd,
		hintId,
		choose,
		pendingLastingAllow,
		settleLastingAllow: (confirmed): void => {
			const option = props.options.find(({ id }) => id === pendingLastingAllow?.optionId);
			setPendingLastingAllow(null);
			if (confirmed && !locked && option !== undefined) submit(option);
		},
		onCardKeyDown: (event): void => {
			const { target } = event;
			// A menu or dialog of this card is its child in React but not on the page.
			if (!(target instanceof Element) || !event.currentTarget.contains(target)) return;
			if (event.defaultPrevented || event.repeat) return;
			if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			if (target.closest('input, textarea, select, [contenteditable]') !== null) return;
			// This card's open menu owns the keys, even while the focus is still on its button.
			if (event.currentTarget.querySelector('[aria-expanded="true"]') !== null) return;
			if (!/^[1-9]$/u.test(event.key)) return;
			const { abort, decline, primaryAllow, timedAllow, extraAllows } = arrangement;
			const option = [abort, decline, primaryAllow, timedAllow, ...extraAllows].find(
				(candidate) => String(candidate?.id) === event.key,
			);
			if (option === undefined) return;
			event.preventDefault();
			choose(option);
		},
	};
}

function keyShortcut(option: OfferedOption): string | undefined {
	return option.id <= 9 ? String(option.id) : undefined;
}

/** Says why Allow is off. Its line stays in place afterwards, so the buttons never move. */
export function AllowLockedHint(props: {
	readonly choice: ApprovalOptionChoice;
}): ReactElement | null {
	const { choice } = props;
	const { primaryAllow } = choice.arrangement;
	if (primaryAllow === undefined || choice.endSight === 'seen-on-open') return null;
	return (
		<p
			id={choice.hintId}
			data-sb-allow-locked-hint=""
			className={
				choice.endSight === 'unseen'
					? 'text-xs text-muted-foreground'
					: 'invisible text-xs text-muted-foreground'
			}
		>
			Scroll to the end of the request to enable Allow.
		</p>
	);
}

/** Marks where the request ends. Allow opens once this has been in view. */
export function RequestEnd(props: {
	readonly requestId: string;
	readonly choice: ApprovalOptionChoice;
}): ReactElement {
	const { watchEnd } = props.choice;
	return (
		<div
			ref={watchEnd}
			data-sb-approval-request-end={props.requestId}
			aria-hidden="true"
			className="h-px"
		/>
	);
}

function lifetimeLabel(lasts: OptionLifetime, pane: boolean): string {
	if (pane && lasts.kind === 'notVerified') return 'Duration unknown';
	return formatOptionLifetime(lasts).text;
}

/** How long each way to allow lasts. */
export function ApprovalOptionScopes(props: {
	readonly choice: ApprovalOptionChoice;
	readonly pane: boolean;
}): ReactElement | null {
	const { extraAllows, primaryAllow } = props.choice.arrangement;
	if (extraAllows.length > 0)
		return (
			<div className="flex flex-col gap-1.5 rounded-lg border border-border-subtle bg-input/60 px-3 py-2 text-xs">
				<span className="font-medium text-faint-foreground">
					{props.pane ? 'Other ways to allow' : 'Additional allow scopes'}
				</span>
				<div className="flex flex-col gap-1.5">
					{extraAllows.map((option) => (
						<div
							key={option.id}
							className="flex flex-wrap items-center justify-between gap-2 text-xs"
						>
							<span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
								<span className="truncate">{lifetimeLabel(option.lasts, props.pane)}</span>
							</span>
							<OptionLifetimeWarningBadge lasts={option.lasts} />
						</div>
					))}
				</div>
			</div>
		);
	return primaryAllow === undefined ? null : (
		<div className="flex flex-wrap items-center gap-1.5">
			<OptionLifetimeBadge lasts={primaryAllow.lasts} />
		</div>
	);
}

function OptionButton(props: {
	readonly option: OfferedOption;
	readonly choice: ApprovalOptionChoice;
	readonly variant: 'destructive' | 'destructive-outline' | 'positive' | 'positive-outline';
	readonly confirmedLabel: string;
	/** The option whose confirmation this button shows, when it stands in for a menu's choice. */
	readonly confirms?: OfferedOption | undefined;
	readonly shape?: 'default' | 'split-left';
	readonly icon: ReactNode;
}): ReactElement {
	const { choice, option } = props;
	const allow = option.effect === 'allow';
	const waitsForEnd = allow && !choice.locked && choice.endSight === 'unseen';
	return (
		<ConfirmActionButton
			type="button"
			size="sm-wrap"
			variant={props.variant}
			tone={allow ? 'positive' : 'destructive'}
			state={choice.confirmation.stateFor((props.confirms ?? option).id)}
			confirmedLabel={props.confirmedLabel}
			aria-keyshortcuts={keyShortcut(option)}
			aria-describedby={waitsForEnd ? choice.hintId : undefined}
			aria-disabled={waitsForEnd ? true : undefined}
			disabled={choice.locked || waitsForEnd}
			shape={props.shape ?? 'default'}
			onClick={(): void => choice.choose(option)}
		>
			{props.icon}
			<span>{visibleLiteralText(option.label)}</span>
			{allow ? <OptionLifetimeWarningBadge lasts={option.lasts} /> : null}
		</ConfirmActionButton>
	);
}

/** Abort on the left; Decline and every way to allow on the right. */
export function ApprovalOptionButtons(props: {
	readonly choice: ApprovalOptionChoice;
	readonly pane: boolean;
}): ReactElement {
	const { choice, pane } = props;
	const { abort, decline, primaryAllow, timedAllow, extraAllows } = choice.arrangement;
	const { confirmedAction } = choice.confirmation;
	const allowLocked = choice.locked || choice.endSight === 'unseen';
	const iconClass = pane ? 'hidden size-3.5 @lg:block' : 'size-3.5';
	return (
		<div
			className={
				pane
					? 'flex flex-nowrap items-center justify-between gap-1.5 overflow-x-auto border-t border-border-subtle pt-3'
					: 'flex flex-wrap items-center justify-between gap-3 pt-0.5'
			}
		>
			<div className="flex min-w-0 items-center gap-2">
				{abort === undefined ? null : (
					<OptionButton
						option={abort}
						choice={choice}
						variant="destructive"
						confirmedLabel="Aborted"
						icon={
							<SquareIcon
								className={pane ? 'hidden size-3 fill-current @lg:block' : 'size-3 fill-current'}
								aria-hidden="true"
							/>
						}
					/>
				)}
			</div>
			<div
				className={
					pane
						? 'flex flex-nowrap items-center justify-end gap-1.5'
						: 'flex min-w-0 flex-wrap items-center justify-end gap-2'
				}
			>
				{decline === undefined ? null : (
					<OptionButton
						option={decline}
						choice={choice}
						variant="destructive-outline"
						confirmedLabel="Declined"
						icon={<XIcon className={iconClass} aria-hidden="true" />}
					/>
				)}
				{timedAllow === undefined ? null : (
					<OptionButton
						option={timedAllow}
						choice={choice}
						variant="positive-outline"
						confirmedLabel="Allowed"
						icon={<ClockIcon className={iconClass} aria-hidden="true" />}
					/>
				)}
				{primaryAllow === undefined ? null : (
					<div className="inline-flex max-w-full min-w-0 items-stretch">
						<OptionButton
							option={primaryAllow}
							choice={choice}
							variant="positive"
							confirmedLabel="Allowed"
							confirms={extraAllows.find((option) => option.id === confirmedAction)}
							shape={
								extraAllows.length > 0 && confirmedAction === undefined ? 'split-left' : 'default'
							}
							icon={<CheckIcon className={iconClass} aria-hidden="true" />}
						/>
						{extraAllows.length > 0 ? (
							<DropdownMenu>
								<DropdownMenuTrigger
									variant="positive-split"
									data-confirm-state={confirmedAction === undefined ? undefined : 'sibling'}
									aria-hidden={confirmedAction === undefined ? undefined : true}
									disabled={allowLocked}
									aria-disabled={allowLocked && !choice.locked ? true : undefined}
									aria-describedby={allowLocked && !choice.locked ? choice.hintId : undefined}
									aria-label="More allow scopes"
								>
									<ChevronDownIcon className="size-3.5" aria-hidden="true" />
								</DropdownMenuTrigger>
								<DropdownMenuContent side="bottom" align="end" width="wide">
									{extraAllows.map((option) => (
										<DropdownMenuItem
											key={option.id}
											layout="stacked"
											aria-keyshortcuts={keyShortcut(option)}
											onClick={(): void => choice.choose(option)}
										>
											<div className="flex w-full items-center justify-between gap-2">
												<span className="min-w-0 font-medium wrap-anywhere text-foreground">
													{visibleLiteralText(option.label)}
												</span>
												<OptionLifetimeWarningBadge lasts={option.lasts} />
											</div>
											<span className="text-xs text-faint-foreground">
												{lifetimeLabel(option.lasts, pane)}
											</span>
										</DropdownMenuItem>
									))}
								</DropdownMenuContent>
							</DropdownMenu>
						) : null}
					</div>
				)}
			</div>
		</div>
	);
}

/** Asks once more before a permission that outlasts the request. */
export function LastingAllowDialog(props: {
	readonly choice: ApprovalOptionChoice;
	readonly title: string;
	/** What is being allowed, in the agent's own words. */
	readonly details: readonly DestructiveConfirmDialogMetadataRow[];
}): ReactElement | null {
	const { choice } = props;
	const pending = choice.pendingLastingAllow;
	if (pending === null) return null;
	return (
		<DestructiveConfirmDialog
			open
			severity="warning"
			title="Allow until changed?"
			summary="This permission will outlast the current request."
			target={{
				label: visibleLiteralText(props.title),
				metadata: [
					...props.details.map((row) => ({
						...row,
						label: visibleLiteralText(row.label),
						value: visibleLiteralText(row.value),
					})),
					{
						label: 'Saved in',
						value: pending.kept === 'agentRulesFile' ? 'Rules file' : 'Settings file',
					},
				],
			}}
			consequences={[
				'The agent saves this permission.',
				'Matching requests can run without asking you again.',
			]}
			reversibility="Remove the permission from the agent’s file to require approval again."
			confirmIcon={<ShieldAlertIcon className="size-3.5" aria-hidden="true" />}
			confirmLabel="Allow persistently"
			disabled={choice.locked}
			onOpenChange={(open: boolean): void => {
				if (!open) choice.settleLastingAllow(false);
			}}
			onConfirm={(): void => choice.settleLastingAllow(true)}
		/>
	);
}
