import { Alert, AlertDescription, AlertTitle } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@agent-collaboration/switchboard-ui/ui/table';
import { cn } from 'cn';
import {
	AlertCircleIcon,
	CompassIcon,
	InfoIcon,
	KeyRoundIcon,
	LaptopIcon,
	MessageSquareIcon,
	PlugIcon,
	TerminalIcon,
	LayersIcon,
	ShieldAlertIcon,
	ShieldCheckIcon,
	Trash2Icon,
} from 'lucide-react';
import type { ReactElement } from 'react';

import type {
	BoardThreadView,
	BoardReplyTarget,
	BoardNudgeTarget,
	BoardSessionLiveness,
} from '../admin/boards-inbox-view-model';
import { BoardInboxList, LiveAgentsList } from './switchboard-board-sections';
export { composerNudgeTarget } from './switchboard-board-sections';
import { formatShortId } from '../admin/format-short-id';
import type {
	ClarifyTargetKind,
	KnownWorkspaceSummary,
	SwitchboardSection,
} from '../catalog/switchboard-catalog';

const approvalPresentation = {
	'machine-login': { icon: LaptopIcon, label: 'Machine login' },
	'session-action': { icon: TerminalIcon, label: 'Session action' },
	'session-join': { icon: TerminalIcon, label: 'CLI session' },
	'provider-approval': { icon: ShieldCheckIcon, label: 'Tool approval' },
	'provider-question': { icon: MessageSquareIcon, label: 'Question' },
	'portal-tool-approval': { icon: PlugIcon, label: 'Portal' },
	external: { icon: ShieldCheckIcon, label: 'External' },
};
export type ComposerApprovalSummaryKind = keyof typeof approvalPresentation;
export type ComposerPendingApprovalsState =
	| 'loaded'
	| 'partial'
	| 'loading'
	| 'unavailable'
	| 'unmounted';
export interface ComposerApprovalSummaryItem {
	readonly id: string;
	readonly kind: ComposerApprovalSummaryKind;
	readonly badgeLabel?: string;
	readonly href?: string;
	readonly workspaceIds?: readonly string[];
	readonly title: string;
	readonly workspaceId?: string;
	readonly subtitle?: string;
}

export interface ComposerLiveAgentItem {
	readonly actorId: string;
	readonly displayName: string;
	readonly workspaceId: string;
	readonly workspaceName: string;
	readonly machineId: string;
	readonly machineLabel: string;
	readonly sessionId: string;
	readonly liveness: BoardSessionLiveness;
	readonly sourceThreadId: string | null;
	readonly sourceThreadTitle: string | null;
}

export interface SwitchboardComposerCallbacks {
	readonly boardThreads?: readonly BoardThreadView[];
	readonly unreadThreadIds?: ReadonlySet<string>;
	readonly knownMachineLabels?: ReadonlyMap<string, string>;
	readonly connectedMachineIds?: ReadonlySet<string>;
	readonly liveAgents?: readonly ComposerLiveAgentItem[];
	readonly onSelectBoardThread?: (threadId: string) => void;
	readonly onReplyOnBoard?: (target: BoardReplyTarget) => void;
	readonly onNudgeAgent?: (target: BoardNudgeTarget) => void;
	readonly onClarify: (refinedPrompt: string) => void;
	/** Trusted workspace records from client state; used to display friendly workspace names. */
	readonly knownWorkspaces?: readonly KnownWorkspaceSummary[];
	/** Pending approvals rendered by `approvalSummaryList`. */
	readonly pendingApprovalsState?: ComposerPendingApprovalsState;
	readonly onOpenApproval?: (approvalId: string) => void;
	readonly onNavigate?: (href: string) => void;
	readonly pendingApprovals?: readonly ComposerApprovalSummaryItem[];
}

export interface SwitchboardSectionRendererProps {
	readonly section: SwitchboardSection;
	readonly callbacks: SwitchboardComposerCallbacks;
}

/** Framed 32px icon box shared by structured entity rows (clarify choices, approval summaries). */
function EntityIconBox(props: { readonly children: ReactElement }): ReactElement {
	return (
		<span
			aria-hidden="true"
			className="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-elevated text-primary-text"
		>
			{props.children}
		</span>
	);
}

function ClarifyTargetIcon(props: { readonly targetKind: ClarifyTargetKind }): ReactElement {
	switch (props.targetKind) {
		case 'passkey':
			return <KeyRoundIcon className="size-4" aria-hidden="true" />;
		case 'device':
			return <LaptopIcon className="size-4" aria-hidden="true" />;
		case 'workspace':
			return <LayersIcon className="size-4" aria-hidden="true" />;
		case 'approval':
			return <ShieldCheckIcon className="size-4" aria-hidden="true" />;
		case 'security':
			return <ShieldAlertIcon className="size-4" aria-hidden="true" />;
		case 'general':
			return <CompassIcon className="size-4" aria-hidden="true" />;
		default: {
			const exhaustive: never = props.targetKind;
			return exhaustive;
		}
	}
}

/**
 * Secondary line for an approval summary row: the caller's subtitle, otherwise the friendly
 * workspace name (never a raw workspace slug or full ID).
 */
function describeApprovalSummaryItem(
	item: ComposerApprovalSummaryItem,
	knownWorkspaces: readonly KnownWorkspaceSummary[] | undefined,
): string | null {
	if (item.subtitle !== undefined && item.subtitle.trim().length > 0) {
		return item.subtitle;
	}
	const workspaceId = item.workspaceId?.trim();
	if (workspaceId === undefined || workspaceId.length === 0) {
		return null;
	}
	const workspaceName =
		knownWorkspaces?.find((ws) => ws.id === workspaceId)?.name ?? formatShortId(workspaceId);
	return `Workspace ${workspaceName}`;
}

const approvalNotices = {
	unknown: ['Unknown workspace', 'Workspace not recognized.'],
	unmounted: ['Approvals page', 'Pending approvals load on the Approvals page.'],
	loading: ['Loading', 'Loading pending approvals…'],
	unavailable: ['Unavailable', "Approvals couldn't be loaded right now."],
} as const;

const TIMELINE_DOT_CLASS: Readonly<Record<'neutral' | 'info' | 'warning' | 'destructive', string>> =
	{
		neutral: 'bg-muted-foreground',
		info: 'bg-primary',
		warning: 'bg-warning',
		destructive: 'bg-destructive',
	};

/**
 * Exhaustive TypeScript renderer for every `SwitchboardSection` kind.
 * Adding a new section kind to `SwitchboardSectionSchema` without adding a case here
 * fails compilation via the `never` exhaustiveness check.
 */
export function SwitchboardSectionRenderer({
	section,
	callbacks,
}: SwitchboardSectionRendererProps): ReactElement {
	const pendingApprovals = callbacks.pendingApprovals ?? [];

	switch (section.kind) {
		case 'clarifyChoices':
			return (
				<div className="flex flex-col gap-2.5">
					<p className="text-xs text-muted-foreground">{section.question}</p>
					<ul className="flex flex-col gap-2">
						{section.choices.map((choice) => (
							<li
								key={`${choice.targetKind}:${choice.targetTitle}:${choice.refinedPrompt}`}
								data-sb-clarify-target={choice.targetKind}
								className="flex items-center gap-3 rounded-lg border border-border-subtle bg-card/50 px-3.5 py-2.5"
							>
								<EntityIconBox>
									<ClarifyTargetIcon targetKind={choice.targetKind} />
								</EntityIconBox>
								<div className="flex min-w-0 flex-1 flex-col">
									<span className="truncate text-sm font-semibold text-foreground">
										{choice.targetTitle}
									</span>
									{choice.targetSubtitle !== null && choice.targetSubtitle.trim().length > 0 ? (
										<span className="truncate text-xs text-faint-foreground">
											{choice.targetSubtitle}
										</span>
									) : null}
								</div>
								<Button
									type="button"
									variant={choice.destructive ? 'destructive' : 'outline'}
									size="sm"
									phoneHitbox
									// Short visible verb; the accessible name keeps the target so screen
									// readers can tell "Remove YubiKey…" from "Remove MacBook…".
									aria-label={`${choice.actionLabel} ${choice.targetTitle}`}
									onClick={(): void => {
										callbacks.onClarify(choice.refinedPrompt);
									}}
								>
									{choice.destructive ? (
										<Trash2Icon className="size-3.5" aria-hidden="true" />
									) : null}
									<span>{choice.actionLabel}</span>
								</Button>
							</li>
						))}
					</ul>
				</div>
			);

		case 'dataTable':
			return (
				<div className="flex flex-col gap-2">
					<h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
						{section.title}
					</h4>
					{section.rows.length === 0 ? (
						<p className="rounded-lg border border-border-subtle bg-muted/30 px-3.5 py-3 text-xs text-muted-foreground">
							{section.emptyMessage}
						</p>
					) : (
						<div className="overflow-hidden rounded-lg border border-border-subtle">
							<Table>
								<TableHeader>
									<TableRow>
										{section.columns.map((column) => (
											<TableHead key={column}>{column}</TableHead>
										))}
									</TableRow>
								</TableHeader>
								<TableBody>
									{section.rows.map((row, rowIndex) => (
										<TableRow key={`row-${String(rowIndex)}`}>
											{section.columns.map((column, colIndex) => (
												<TableCell key={`${column}-${String(colIndex)}`}>
													{row[colIndex] ?? ''}
												</TableCell>
											))}
										</TableRow>
									))}
								</TableBody>
							</Table>
						</div>
					)}
				</div>
			);

		case 'boardInboxList':
			return <BoardInboxList section={section} callbacks={callbacks} />;
		case 'liveAgentsList':
			return <LiveAgentsList section={section} callbacks={callbacks} />;
		case 'approvalSummaryList': {
			const trimmedWorkspaceId = section.workspaceId?.trim();
			const scoped = trimmedWorkspaceId
				? pendingApprovals.filter(
						(item) =>
							item.workspaceId === trimmedWorkspaceId ||
							item.workspaceIds?.includes(trimmedWorkspaceId),
					)
				: pendingApprovals;
			const baseState = callbacks.pendingApprovalsState ?? 'unmounted';
			const unknownWorkspace =
				(baseState === 'loaded' || baseState === 'partial') &&
				Boolean(trimmedWorkspaceId) &&
				callbacks.knownWorkspaces !== undefined &&
				!callbacks.knownWorkspaces.some((ws) => ws.id === trimmedWorkspaceId) &&
				!callbacks.boardThreads?.some((thread) => thread.workspaceId === trimmedWorkspaceId) &&
				!callbacks.liveAgents?.some((agent) => agent.workspaceId === trimmedWorkspaceId) &&
				scoped.length === 0;
			const state = unknownWorkspace ? 'unknown' : baseState;
			if (state !== 'loaded' && state !== 'partial') {
				const [label, message] = approvalNotices[state];
				return (
					<div className="flex flex-col items-start gap-2">
						<Badge variant={state === 'unavailable' ? 'warning' : 'neutral'}>{label}</Badge>
						<p className="text-xs text-muted-foreground">{message}</p>
						{callbacks.onNavigate && (state === 'unavailable' || state === 'unmounted') ? (
							<Button
								type="button"
								variant="outline"
								size="xs"
								phoneHitbox
								onClick={() => callbacks.onNavigate?.('/approvals')}
							>
								Open Approvals
							</Button>
						) : null}
					</div>
				);
			}
			const matching =
				section.filter === 'all' ? scoped : scoped.filter((item) => item.kind === 'machine-login');
			const workspaceLabel =
				trimmedWorkspaceId === undefined || trimmedWorkspaceId.length === 0
					? undefined
					: (callbacks.knownWorkspaces?.find((ws) => ws.id === trimmedWorkspaceId)?.name ??
						formatShortId(trimmedWorkspaceId));
			return (
				<div className="flex flex-col gap-2">
					<div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
						<span>
							Filter:{' '}
							<strong className="text-foreground">
								{section.filter === 'machine-login' ? 'Machine login' : 'All requests'}
							</strong>
							{workspaceLabel === undefined ? null : (
								<span title={trimmedWorkspaceId}>{` · workspace ${workspaceLabel}`}</span>
							)}
						</span>
						<Badge variant={matching.length > 0 ? 'warning' : 'neutral'}>
							{String(matching.length)}
							{state === 'partial' ? '+' : ''} pending
						</Badge>
					</div>
					{state === 'partial' ? (
						<p className="text-xs text-muted-foreground">
							Showing loaded pending approvals; additional requests may be waiting or unavailable on
							Approvals.
						</p>
					) : null}
					{matching.length === 0 && state === 'loaded' ? (
						<p className="rounded-lg border border-border-subtle bg-muted/30 px-3.5 py-2.5 text-xs text-muted-foreground">
							No matching pending approvals.
						</p>
					) : (
						<ul className="flex flex-col gap-2">
							{matching.map((item) => {
								const { icon: ApprovalIcon, label } = approvalPresentation[item.kind];
								const open =
									item.kind === 'machine-login' ? callbacks.onNavigate : callbacks.onOpenApproval;
								const subtext = describeApprovalSummaryItem(item, callbacks.knownWorkspaces);
								return (
									<li
										key={item.id}
										className="flex items-center gap-3 rounded-lg border border-border-subtle bg-card/50 px-3.5 py-2.5"
									>
										<EntityIconBox>
											<ApprovalIcon className="size-4" aria-hidden="true" />
										</EntityIconBox>
										<div className="flex min-w-0 flex-1 flex-col">
											<span className="truncate text-sm font-semibold text-foreground">
												{item.title}
											</span>
											{subtext === null ? null : (
												<span className="truncate text-xs text-faint-foreground">{subtext}</span>
											)}
										</div>
										<Badge variant="neutral">{item.badgeLabel ?? label}</Badge>
										{open ? (
											<Button
												type="button"
												variant="outline"
												size="xs"
												phoneHitbox
												aria-label={`Open ${item.title}`}
												onClick={() =>
													open(item.kind === 'machine-login' ? (item.href ?? '/device') : item.id)
												}
											>
												Open
											</Button>
										) : null}
									</li>
								);
							})}
						</ul>
					)}
				</div>
			);
		}

		case 'statusNotice':
			return (
				<Alert variant={section.tone}>
					{section.tone === 'info' ? (
						<InfoIcon className="mt-0.5 size-4 shrink-0 text-primary-text" aria-hidden="true" />
					) : (
						<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
					)}
					<div>
						<AlertTitle>{section.title}</AlertTitle>
						<AlertDescription>{section.detail}</AlertDescription>
					</div>
				</Alert>
			);

		case 'keyValueList':
			return (
				<div className="flex flex-col gap-2">
					<h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
						{section.title}
					</h4>
					<dl className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-muted/30">
						{section.items.map((item, index) => (
							<div
								key={`${item.label}-${String(index)}`}
								className="flex flex-wrap items-baseline justify-between gap-2 px-3.5 py-2.5 text-xs"
							>
								<dt className="text-muted-foreground">{item.label}</dt>
								<dd
									className={cn(
										'min-w-0 break-all text-right font-medium text-foreground',
										item.monospace ? 'font-mono' : '',
									)}
								>
									{item.value.length > 0 ? item.value : '—'}
								</dd>
							</div>
						))}
					</dl>
				</div>
			);

		case 'timelineList':
			return (
				<div className="flex flex-col gap-2">
					<h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
						{section.title}
					</h4>
					<ol className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-muted/30 p-3.5">
						{section.entries.map((entry, index) => (
							<li
								key={`${entry.timestamp}-${entry.label}-${String(index)}`}
								className="flex items-start gap-2.5 text-xs"
							>
								<span
									aria-hidden="true"
									className={cn(
										'mt-1 size-2 shrink-0 rounded-full',
										TIMELINE_DOT_CLASS[entry.tone],
									)}
								/>
								<div className="flex min-w-0 flex-1 flex-col gap-0.5">
									<div className="flex flex-wrap items-baseline justify-between gap-2">
										<span className="font-medium text-foreground">{entry.label}</span>
										<time className="font-mono text-faint-foreground">{entry.timestamp}</time>
									</div>
									{entry.detail !== null && entry.detail.trim().length > 0 ? (
										<p className="text-muted-foreground">{entry.detail}</p>
									) : null}
								</div>
							</li>
						))}
					</ol>
				</div>
			);

		default: {
			const exhaustive: never = section;
			return exhaustive;
		}
	}
}
