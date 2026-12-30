/** @jsxImportSource react */
import {
	TimedApprovalPassesDrawer,
	approvalLeaseDurationPresetSchema,
	type TimedApprovalPassesDrawerProps,
	type ApprovalRequestRecord,
	type ApprovalLeaseTarget,
} from '@agent-collaboration/switchboard-auth-ui/approval-workbench';
import { ChunkErrorBoundary } from '@agent-collaboration/switchboard-ui';
import { useQuery } from '@tanstack/react-query';
import { useState, useRef, type ReactElement } from 'react';

import {
	loadApprovalLeases,
	isCurrentLease,
	endedGrantWords,
	readPreferredLeaseDuration,
	savePreferredLeaseDuration,
	submitGrantApprovalLease,
	submitRevokeApprovalLease,
	grantLeaseOutcomeWords,
	revokeLeaseOutcomeWords,
	mapWireApprovalLeaseToRecord,
} from './approval-leases-calls';
import { browserLocalStorage } from './live-compose-nudge';
import {
	approvalLeaseGrantKey,
	centralQueryKey,
	PersonLinkQueryFailure,
} from './person-link-query-factories';
import type { PersonLinkStore } from './person-link-store';
import { loadMachinesKnownWorkspaces } from './person-machines-calls';

interface LiveDrawerProps extends Pick<TimedApprovalPassesDrawerProps, 'open' | 'onOpenChange'> {
	readonly store: PersonLinkStore;
	readonly nextId: () => string;
	readonly requests: readonly ApprovalRequestRecord[];
	readonly nowMs: number;
}
export function LiveApprovalLeasesDrawer(props: LiveDrawerProps): ReactElement {
	const { store, nextId, nowMs } = props;
	const { sessionGeneration, organizationId } = store.getSnapshot();
	const [preferredDuration, setPreferredDuration] = useState(() =>
		readPreferredLeaseDuration(browserLocalStorage()),
	);
	const [notice, setNotice] = useState<TimedApprovalPassesDrawerProps['notice']>(null);
	const [pending, setPending] = useState<TimedApprovalPassesDrawerProps['pending']>(null);
	const inFlight = useRef(false);
	const listing = useQuery(
		{
			queryKey: centralQueryKey(sessionGeneration, organizationId, 'listApprovalLeases', {
				shape: 'batch',
				includeEnded: true,
				limit: 50,
			}),
			queryFn: async () => {
				const result = await loadApprovalLeases({ link: store.checked, includeEnded: true });
				if (result.kind !== 'loaded') throw new Error('Timed passes unavailable');
				// An observed grant resolves a lost reply even if the drawer was closed meanwhile.
				for (const lease of result.leases) {
					if (!isCurrentLease(lease)) continue;
					for (const durationPreset of approvalLeaseDurationPresetSchema.options) {
						store.clearRetainedOperationId(
							approvalLeaseGrantKey({ target: lease.target, durationPreset }),
						);
					}
				}
				return result;
			},
			refetchInterval: 30_000,
		},
		store.queryClient,
	);
	const workspaces = useQuery(
		{
			queryKey: centralQueryKey(sessionGeneration, organizationId, 'listOrganizationWorkspaces', {
				shape: 'options',
				limit: 100,
			}),
			staleTime: 15_000,
			queryFn: () => loadMachinesKnownWorkspaces({ link: store.checked, nextId }),
		},
		store.queryClient,
	);
	const workspaceNames = new Map(
		(workspaces.isError ? [] : (workspaces.data ?? [])).map((row) => [
			row.workspaceId,
			row.workspaceName,
		]),
	);
	const refused =
		listing.error instanceof PersonLinkQueryFailure &&
		listing.error.detail.kind === 'link-refused' &&
		listing.error.detail.reason.kind === 'notPermitted';
	const passes: TimedApprovalPassesDrawerProps['passes'] = listing.isError
		? { kind: refused ? 'not-permitted' : 'unavailable' }
		: listing.isPending
			? { kind: 'loading' }
			: {
					kind: 'loaded',
					leases: listing.data.leases.map((lease) =>
						mapWireApprovalLeaseToRecord(lease, workspaceNames, nowMs),
					),
					hasMore: listing.data.hasMore,
				};
	const sessionIds = [
		...new Set(
			props.requests.flatMap((request) =>
				'offer' in request && 'options' in request.offer && request.sessionId
					? [request.sessionId]
					: [],
			),
		),
	];
	async function changePass(
		action: { kind: 'grant'; target: ApprovalLeaseTarget } | { kind: 'revoke'; id: string },
	): Promise<void> {
		if (inFlight.current || !store.isActive()) return;
		inFlight.current = true;
		setPending(action);
		setNotice(null);
		try {
			const operationId = nextId();
			if (action.kind === 'grant') {
				const result = await submitGrantApprovalLease({
					link: store.link,
					operationId,
					target: action.target,
					durationPreset: preferredDuration,
				});
				if (!store.isActive()) return;
				const refreshed = await listing.refetch();
				if (result.kind !== 'granted' || !isCurrentLease(result.lease)) {
					setNotice({ text: grantLeaseOutcomeWords(result), tone: 'warning' });
				} else if (!refreshed.isSuccess) {
					setNotice({ text: grantLeaseOutcomeWords({ kind: 'unavailable' }), tone: 'warning' });
				} else {
					// A replay returns the original receipt. Only a fresh list can confirm it still applies.
					const current = refreshed.data.leases.some(
						(lease) =>
							lease.approvalGrantLeaseId === result.lease.approvalGrantLeaseId &&
							isCurrentLease(lease),
					);
					setNotice(
						current
							? { text: grantLeaseOutcomeWords(result), tone: 'positive' }
							: { text: endedGrantWords, tone: 'warning' },
					);
				}
			} else {
				const result = await submitRevokeApprovalLease({
					link: store.link,
					operationId,
					approvalGrantLeaseId: action.id,
				});
				setNotice({
					text: revokeLeaseOutcomeWords(result),
					tone: result.kind === 'revoked' ? 'positive' : 'warning',
				});
				if (store.isActive()) await listing.refetch();
			}
		} catch {
			setNotice({
				text: 'The change could not be confirmed. Refresh to check your passes.',
				tone: 'destructive',
			});
		} finally {
			inFlight.current = false;
			setPending(null);
		}
	}
	return (
		<ChunkErrorBoundary
			onRetry={TimedApprovalPassesDrawer.retry}
			onClose={() => props.onOpenChange(false)}
		>
			<TimedApprovalPassesDrawer
				open={props.open}
				onOpenChange={props.onOpenChange}
				passes={passes}
				workspaces={workspaces.isError ? 'unavailable' : (workspaces.data ?? 'loading')}
				sessionIds={sessionIds}
				pending={pending}
				notice={notice}
				selectedDuration={preferredDuration}
				onSelectDuration={(preset) => {
					setPreferredDuration(preset);
					savePreferredLeaseDuration(browserLocalStorage(), preset);
				}}
				onGrant={(target) => {
					void changePass({ kind: 'grant', target });
				}}
				onRevoke={(id) => {
					void changePass({ kind: 'revoke', id });
				}}
				onRefresh={() => {
					setNotice(null);
					void listing.refetch();
					void workspaces.refetch();
				}}
			/>
		</ChunkErrorBoundary>
	);
}
