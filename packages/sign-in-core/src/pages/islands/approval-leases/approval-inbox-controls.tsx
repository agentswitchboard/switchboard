/** @jsxImportSource react */
import {
	RefreshApprovals,
	TimedPassesButton,
	type ApprovalRequestRecord,
} from '@agent-collaboration/switchboard-auth-ui/approval-workbench';
import { ChunkErrorBoundary, lazyChunk } from '@agent-collaboration/switchboard-ui';
import { Suspense, useMemo, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';

import type { LiveApprovalsViewProps } from '../live-approvals-view';
import type { PersonLinkStore } from '../person-link-store';

const LiveApprovalLeasesDrawer = lazyChunk(async () => ({
	default: (await import('./live-approval-leases-drawer')).LiveApprovalLeasesDrawer,
}));

type InboxScope = Pick<LiveApprovalsViewProps, 'organizationId' | 'personLink'>;

interface OpenPassDrawer {
	readonly scope: InboxScope;
	readonly sessionIds: readonly string[];
}

interface PassDrawer {
	readonly content: ReactElement | null;
	readonly open: (sessionIds: readonly string[]) => void;
	readonly updateSessions: (sessionIds: readonly string[]) => void;
}

// The pending and ready inboxes replace each other. Their drawer must outlive both.
export function useApprovalPassDrawer(
	scope: InboxScope,
	store: PersonLinkStore,
	nowMs: number,
): PassDrawer {
	const [drawer, setDrawer] = useState<OpenPassDrawer | null>(null);
	if (drawer && drawer.scope !== scope) setDrawer(null);
	const close = (): void => setDrawer(null);
	return {
		open: (sessionIds) => setDrawer({ scope, sessionIds }),
		updateSessions: (sessionIds) => {
			if (!drawer || drawer.scope !== scope) return;
			if (
				drawer.sessionIds.length !== sessionIds.length ||
				sessionIds.some((id, index) => drawer.sessionIds[index] !== id)
			) {
				setDrawer({ scope, sessionIds });
			}
		},
		content:
			drawer?.scope === scope ? (
				<ChunkErrorBoundary
					resetKey={scope.organizationId}
					onRetry={LiveApprovalLeasesDrawer.retry}
					onClose={close}
				>
					<Suspense fallback={<div role="status">Loading timed passes…</div>}>
						<LiveApprovalLeasesDrawer
							open
							onOpenChange={(next) => {
								if (!next) close();
							}}
							store={store}
							nextId={scope.personLink.nextId}
							sessionIds={drawer.sessionIds}
							nowMs={nowMs}
						/>
					</Suspense>
				</ChunkErrorBoundary>
			) : null,
	};
}

export function ApprovalInboxControls(props: {
	readonly passDrawer: PassDrawer;
	readonly requests: readonly ApprovalRequestRecord[];
	readonly refreshing: boolean;
	readonly onRefresh: () => void;
	readonly phoneRefreshSlot: HTMLDivElement | null | undefined;
	readonly refreshSlot: HTMLDivElement | null | undefined;
}): ReactElement {
	const { passDrawer, requests, phoneRefreshSlot, refreshSlot, refreshing, onRefresh } = props;
	const sessionIds = useMemo(() => {
		const eligible = new Set<string>();
		for (const request of requests) {
			if ('offer' in request && 'options' in request.offer && request.sessionId)
				eligible.add(request.sessionId);
		}
		return [...eligible];
	}, [requests]);
	const openPasses = (): void => passDrawer.open(sessionIds);
	const desktop = (
		<div className="flex items-center gap-2">
			<TimedPassesButton onOpen={openPasses} />
			<RefreshApprovals refreshing={refreshing} onRefresh={onRefresh} />
		</div>
	);
	return (
		<>
			{phoneRefreshSlot
				? createPortal(
						<>
							<TimedPassesButton compact onOpen={openPasses} />
							<RefreshApprovals iconOnly refreshing={refreshing} onRefresh={onRefresh} />
						</>,
						phoneRefreshSlot,
					)
				: null}
			{refreshSlot
				? createPortal(desktop, refreshSlot)
				: refreshSlot === undefined
					? desktop
					: null}
			{passDrawer.content && (
				<span
					hidden
					ref={(node) => {
						if (node) passDrawer.updateSessions(sessionIds);
					}}
				/>
			)}
		</>
	);
}
