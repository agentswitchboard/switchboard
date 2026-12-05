import { Alert, AlertDescription, AlertTitle } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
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
	LayersIcon,
	ShieldAlertIcon,
	ShieldCheckIcon,
	Trash2Icon,
	XIcon,
} from 'lucide-react';
import type { ReactElement } from 'react';

import { formatShortId } from '../admin/format-short-id';
import type {
	ClarifyTargetKind,
	ComposerDestination,
	KnownPasskeySummary,
	KnownWorkspaceSummary,
	SwitchboardComposedView,
	SwitchboardDetailDrawerView,
	SwitchboardProposalPayload,
	SwitchboardReadOnlySection,
	SwitchboardSection,
} from '../catalog/switchboard-catalog';
import {
	CreateWorkspaceProposalFields,
	RemovePasskeyProposalCard,
	type ProposalSubmitInput,
} from './proposal-section-cards';

export interface ComposerApprovalSummaryItem {
	readonly id: string;
	readonly kind: 'machine-login';
	readonly title: string;
	readonly workspaceId?: string;
	readonly subtitle?: string;
}

export interface SwitchboardComposerCallbacks {
	readonly onClear: () => void;
	readonly onClarify: (refinedPrompt: string) => void;
	readonly onDiscardProposal: (proposalId: string) => void;
	readonly onSubmitProposal: (input: ProposalSubmitInput) => void;
	readonly onUpdateProposalPayload?: (payload: SwitchboardProposalPayload) => void;
	readonly onOpenDestination?: (destination: ComposerDestination) => void;
	/** Trusted passkey records from client state; used to resolve `removePasskey` strictly by ID. */
	readonly knownPasskeys?: readonly KnownPasskeySummary[];
	/** Trusted workspace records from client state; used to display friendly workspace names. */
	readonly knownWorkspaces?: readonly KnownWorkspaceSummary[];
	/** Pending approvals rendered by `approvalSummaryList`. */
	readonly pendingApprovals?: readonly ComposerApprovalSummaryItem[];
	/** Active organization name for concise proposal metadata lines. */
	readonly organizationName?: string;
	/** When rendering a proposal surface, swaps the Close icon for a clean badge. */
	readonly proposalBadge?: 'proposal' | 'destructive' | null;
	/** Active proposal state when managed externally (e.g. preserving edits across retryable failures). */
	readonly activeProposalPayload?: SwitchboardProposalPayload | null;
	readonly activeProposalError?: string | null;
	readonly activeProposalSubmitting?: boolean;
	/**
	 * Client-owned call to action rendered right-aligned under an inline `show` view, for example
	 * `Open Approvals page` after a destination quick chip. Never supplied by the model.
	 */
	readonly footerAction?: ComposedSurfaceFooterAction | null;
}

export interface ComposedSurfaceFooterAction {
	readonly label: string;
	readonly onSelect: () => void;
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
	const knownPasskeys = callbacks.knownPasskeys ?? [];
	const pendingApprovals = callbacks.pendingApprovals ?? [];
	const activeError = callbacks.activeProposalError ?? null;
	const submitting = callbacks.activeProposalSubmitting ?? false;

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
									className="sb-phone-hitbox"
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

		case 'editableProposal': {
			const effectivePayload = callbacks.activeProposalPayload ?? section.payload;
			if (effectivePayload.proposalKind === 'createWorkspace') {
				return (
					<CreateWorkspaceProposalFields
						proposalId="prop-create-workspace"
						initialName={effectivePayload.name}
						initialDescription={effectivePayload.description}
						advisoryTitle={section.advisoryTitle}
						confirmLabel={section.confirmLabel}
						{...(callbacks.organizationName === undefined
							? {}
							: { organizationName: callbacks.organizationName })}
						errorMessage={activeError}
						submitting={submitting}
						{...(callbacks.onUpdateProposalPayload === undefined
							? {}
							: { onUpdate: callbacks.onUpdateProposalPayload })}
						onDiscard={callbacks.onDiscardProposal}
						onSubmit={callbacks.onSubmitProposal}
					/>
				);
			}
			return (
				<RemovePasskeyProposalCard
					proposalId={`prop-remove-passkey-${effectivePayload.passkeyId}`}
					passkeyId={effectivePayload.passkeyId}
					confirmLabel={section.confirmLabel}
					knownPasskeys={knownPasskeys}
					errorMessage={activeError}
					submitting={submitting}
					onDiscard={callbacks.onDiscardProposal}
					onSubmit={callbacks.onSubmitProposal}
				/>
			);
		}

		case 'approvalSummaryList': {
			const matching = pendingApprovals.filter((item) => {
				if (section.filter === 'machine-login' && item.kind !== 'machine-login') {
					return false;
				}
				if (section.workspaceId !== null && item.workspaceId !== section.workspaceId) {
					return false;
				}
				return true;
			});
			const trimmedWorkspaceId = section.workspaceId?.trim();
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
							{String(matching.length)} pending
						</Badge>
					</div>
					{matching.length === 0 ? (
						<p className="rounded-lg border border-border-subtle bg-muted/30 px-3.5 py-2.5 text-xs text-muted-foreground">
							No matching pending approvals.
						</p>
					) : (
						<ul className="flex flex-col gap-2">
							{matching.map((item) => {
								const subtext = describeApprovalSummaryItem(item, callbacks.knownWorkspaces);
								return (
									<li
										key={item.id}
										className="flex items-center gap-3 rounded-lg border border-border-subtle bg-card/50 px-3.5 py-2.5"
									>
										<EntityIconBox>
											<LaptopIcon className="size-4" aria-hidden="true" />
										</EntityIconBox>
										<div className="flex min-w-0 flex-1 flex-col">
											<span className="truncate text-sm font-semibold text-foreground">
												{item.title}
											</span>
											{subtext === null ? null : (
												<span className="truncate text-xs text-faint-foreground">{subtext}</span>
											)}
										</div>
										<Badge variant="accent">Machine login</Badge>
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

export interface SwitchboardProgressiveDrawerBodyProps {
	readonly sections: readonly SwitchboardReadOnlySection[];
	readonly callbacks: SwitchboardComposerCallbacks;
}

/**
 * Read-only progressive body mounted inside `DetailDrawerHost` while a drawer stream is
 * still in flight (header-only loading state on frame 1, followed by read-only sections).
 */
export function SwitchboardProgressiveDrawerBody({
	sections,
	callbacks,
}: SwitchboardProgressiveDrawerBodyProps): ReactElement {
	return (
		<div className="flex flex-col gap-4">
			{sections.map((section, index) => (
				<SwitchboardSectionRenderer
					key={`${section.kind}-${String(index)}`}
					section={section}
					callbacks={callbacks}
				/>
			))}
			<div
				role="status"
				className="flex items-center gap-2 rounded-lg border border-border-subtle bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground"
			>
				<Spinner />
				<span>{sections.length === 0 ? 'Loading details…' : 'Completing inspection…'}</span>
			</div>
		</div>
	);
}

export interface SwitchboardDetailDrawerRendererProps {
	readonly view: SwitchboardDetailDrawerView;
	readonly callbacks: SwitchboardComposerCallbacks;
}

export function SwitchboardDetailDrawerRenderer({
	view,
	callbacks,
}: SwitchboardDetailDrawerRendererProps): ReactElement {
	return (
		<div className="flex flex-col gap-4">
			{view.sections.map((section, index) => (
				<SwitchboardSectionRenderer
					key={`${section.kind}-${String(index)}`}
					section={section}
					callbacks={callbacks}
				/>
			))}
		</div>
	);
}

export interface SwitchboardComposedViewRendererProps {
	readonly view: SwitchboardComposedView;
	readonly callbacks: SwitchboardComposerCallbacks;
}

function ComposedSurfaceFrame(props: {
	readonly title: string;
	readonly subtitle: string | null;
	readonly proposalBadge: 'proposal' | 'destructive' | null | undefined;
	readonly onClear: () => void;
	readonly footerAction?: ComposedSurfaceFooterAction | null;
	readonly children: ReactElement | readonly ReactElement[];
}): ReactElement {
	const footerAction = props.footerAction ?? null;
	return (
		<section className="sb-composed-surface sb-fade-in flex flex-col gap-3.5 rounded-xl border border-primary/30 p-5">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3 className="text-sm font-semibold text-foreground">{props.title}</h3>
				{props.proposalBadge === 'proposal' ? (
					<Badge variant="composer">Proposal</Badge>
				) : props.proposalBadge === 'destructive' ? (
					<Badge variant="destructive">Destructive</Badge>
				) : (
					<Button
						type="button"
						variant="ghost-faint"
						size="icon-xs"
						aria-label="Close"
						onClick={props.onClear}
					>
						<XIcon className="size-3.5" aria-hidden="true" />
					</Button>
				)}
			</div>
			{props.subtitle !== null && props.subtitle.trim().length > 0 ? (
				<p className="text-xs text-muted-foreground">{props.subtitle}</p>
			) : null}
			{props.children}
			{footerAction === null ? null : (
				<div className="flex justify-end border-t border-border-subtle pt-3">
					<Button type="button" size="sm" onClick={footerAction.onSelect}>
						<span>{footerAction.label}</span>
					</Button>
				</div>
			)}
		</section>
	);
}

export function SwitchboardComposedViewRenderer({
	view,
	callbacks,
}: SwitchboardComposedViewRendererProps): ReactElement {
	switch (view.mode) {
		case 'show':
			return (
				<ComposedSurfaceFrame
					title={view.title}
					subtitle={view.subtitle}
					proposalBadge={null}
					onClear={callbacks.onClear}
					footerAction={callbacks.footerAction ?? null}
				>
					{view.sections.map((section, index) => (
						<SwitchboardSectionRenderer
							key={`${section.kind}-${String(index)}`}
							section={section}
							callbacks={callbacks}
						/>
					))}
				</ComposedSurfaceFrame>
			);

		case 'clarify':
			return (
				<ComposedSurfaceFrame
					title={view.title}
					subtitle={view.subtitle}
					proposalBadge={null}
					onClear={callbacks.onClear}
				>
					<SwitchboardSectionRenderer section={view.clarify} callbacks={callbacks} />
				</ComposedSurfaceFrame>
			);

		case 'propose':
			return (
				<ComposedSurfaceFrame
					title={view.title}
					subtitle={view.subtitle}
					proposalBadge={
						callbacks.proposalBadge ??
						(view.proposal.payload.proposalKind === 'removePasskey' ? 'destructive' : 'proposal')
					}
					onClear={callbacks.onClear}
				>
					<SwitchboardSectionRenderer section={view.proposal} callbacks={callbacks} />
				</ComposedSurfaceFrame>
			);

		case 'detail-drawer':
			return <SwitchboardDetailDrawerRenderer view={view} callbacks={callbacks} />;

		default: {
			const exhaustive: never = view;
			return exhaustive;
		}
	}
}
