import { Button, toast } from '@agent-collaboration/switchboard-ui';
import { ArrowRightIcon } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';

import type { ApprovalQueueItem } from './approval-queue';
import { ApprovalWorkspaces } from './approval-queue-list';
import { STAGING_THREAD } from './boards-workbench-demo';

function ContextSection(props: {
	readonly title: string;
	readonly children: ReactNode;
}): ReactElement {
	return (
		<section className="flex min-w-0 flex-col gap-2.5">
			<h3 className="text-xs font-bold text-foreground">{props.title}</h3>
			{props.children}
		</section>
	);
}

function StatusDot({ online }: { readonly online: boolean }): ReactElement {
	return (
		<span
			aria-hidden="true"
			className={
				online
					? 'size-2 shrink-0 rounded-full bg-positive'
					: 'size-2 shrink-0 rounded-full bg-faint-foreground'
			}
		/>
	);
}

export function ApprovalContext(props: {
	readonly item: ApprovalQueueItem;
	readonly items: readonly ApprovalQueueItem[];
	readonly onOpenBoardThread: (threadId: string) => void;
}): ReactElement {
	const { item } = props;
	const waiting = item.status === 'waiting';
	const requesterStatus = waiting ? (item.online ? 'Active' : 'Offline') : item.outcomeLabel;
	const related =
		(item.kind === 'sessionJoin' ||
			(item.kind === 'sessionAction' && item.request.subject.kind === 'sessionAdmission')) &&
		item.workspaces.some(({ name }) => name === STAGING_THREAD.workspaceName);
	const earlier = props.items.filter(
		(other: ApprovalQueueItem): boolean =>
			other.status !== 'waiting' &&
			other.requestId !== item.requestId &&
			((item.machine !== null && item.machineLabel === other.machineLabel) ||
				item.requester === other.requester),
	);
	return (
		<div className="flex min-w-0 flex-col gap-5 p-3.5 text-xs text-muted-foreground">
			<ContextSection title="Requested by">
				<div className="flex min-w-0 items-center gap-2 rounded-lg border border-wb-border bg-wb-raised px-2.5 py-2">
					<StatusDot online={waiting && item.online} />
					<div className="min-w-0 flex-1">
						<p className="truncate font-bold text-foreground">{item.requester}</p>
						<p className="mt-0.5 text-faint-foreground wrap-anywhere">
							{item.harness} · {item.shortMachineLabel} · {requesterStatus}
						</p>
					</div>
					{waiting ? (
						<Button
							type="button"
							size="xs"
							variant="secondary"
							onClick={(): void => {
								toast.success(`Nudged ${item.requester}`);
							}}
						>
							Nudge
						</Button>
					) : null}
				</div>
			</ContextSection>
			<ContextSection title="Workspace">
				<div className="flex flex-wrap items-center gap-2">
					<ApprovalWorkspaces item={item} />
					{waiting && item.workspaces.length > 0 ? <span>You can approve here</span> : null}
				</div>
			</ContextSection>
			<ContextSection title="Machine">
				<div className="flex min-w-0 items-center gap-2">
					{item.machine === null ? null : <StatusDot online={item.online} />}
					<span className="min-w-0 truncate">{item.machineLabel}</span>
					{item.machine === null ? null : (
						<span className="ml-auto text-faint-foreground">
							{item.online ? 'online' : 'offline'}
						</span>
					)}
				</div>
			</ContextSection>
			{related ? (
				<ContextSection title="Related thread">
					<button
						type="button"
						aria-label={`Related thread: ${STAGING_THREAD.title}`}
						onClick={(): void => props.onOpenBoardThread(STAGING_THREAD.threadId)}
						className="flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-lg border border-wb-border bg-wb-raised px-3 py-2.5 text-left text-sm text-foreground outline-none hover:bg-wb-hover focus-visible:ring-2 focus-visible:ring-ring"
					>
						<span className="min-w-0 wrap-anywhere">{STAGING_THREAD.title}</span>
						<ArrowRightIcon className="size-4 shrink-0" aria-hidden="true" />
					</button>
				</ContextSection>
			) : null}
			<ContextSection title="Earlier decisions">
				{earlier.length === 0 ? (
					<p className="text-faint-foreground">None for this session or machine.</p>
				) : (
					<ul className="flex flex-col gap-2">
						{earlier.map((decision: ApprovalQueueItem): ReactElement => (
							<li key={decision.requestId} className="wrap-anywhere">
								{decision.question} · {decision.outcomeLabel}
							</li>
						))}
					</ul>
				)}
			</ContextSection>
		</div>
	);
}
