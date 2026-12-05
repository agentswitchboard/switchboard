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
import { AlertCircleIcon, ArrowUpRightIcon, InfoIcon, XIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { formatShortId } from '../admin/format-short-id';
import type {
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
}

export interface SwitchboardSectionRendererProps {
	readonly section: SwitchboardSection;
	readonly callbacks: SwitchboardComposerCallbacks;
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
					<div className="flex flex-wrap gap-1.5">
						{section.choices.map((choice) => (
							<Button
								key={`${choice.label}:${choice.refinedPrompt}`}
								type="button"
								variant="chip"
								shape="pill"
								size="xs"
								onClick={(): void => {
									callbacks.onClarify(choice.refinedPrompt);
								}}
							>
								<ArrowUpRightIcon className="size-3" aria-hidden="true" />
								<span>{choice.label}</span>
							</Button>
						))}
					</div>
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
							{matching.map((item) => (
								<li
									key={item.id}
									className="flex items-center justify-between gap-3 rounded-lg border border-border-subtle bg-card/50 px-3.5 py-2.5 text-sm"
								>
									<div className="flex flex-col gap-0.5">
										<span className="font-medium text-foreground">{item.title}</span>
										{item.subtitle === undefined ? null : (
											<span className="text-xs text-muted-foreground">{item.subtitle}</span>
										)}
									</div>
									<Badge variant="accent">
										{item.kind === 'machine-login' ? 'Machine login' : item.kind}
									</Badge>
								</li>
							))}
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
	readonly children: ReactElement | readonly ReactElement[];
}): ReactElement {
	return (
		<section className="sb-composed-surface flex flex-col gap-3.5 rounded-xl border border-primary/30 p-5">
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
