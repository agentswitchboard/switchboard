/**
 * Browser entry for the Bombadil approvals surface: the live `/approvals` composition
 * (live-approvals-view.tsx) with real production components and controlled in-memory requests.
 * The inbox holds provider approvals, a provider question and both D119 session-action kinds
 * across two workspaces, waiting and expired; the Machine logins section sits beside it as on the
 * live page. Decisions update local state and post to the loopback fixture server.
 *
 * Test-only fault: `?fault=wrong-count` skews the rendered "Decided (n)" tab number by one after
 * the first decision, in this wrapper only, so `tabCountConservation` has a known-wrong build.
 */
import {
	ApprovalsHomeView,
	M2ApprovalsInboxView,
	isTerminalApprovalStatus,
	type ApprovalRequestRecord,
	type M2DecideCallRequest,
	type SessionActionApprovalCardRecord,
	type SessionActionApprovalDecision,
} from '@agent-collaboration/switchboard-auth-ui/approvals';
import { SwitchboardShell } from '@agent-collaboration/switchboard-ui';
import * as React from 'react';
import { createRoot } from 'react-dom/client';

import {
	approvalsFixtureOrganizationId,
	approvalsFixtureProviderRequests,
	approvalsFixtureSessionActions,
	type ApprovalsSessionDecisionPost,
} from '#sign-in-test-support/bombadil/approvals-surface-seed';

const fixtureDecisionPath = '/api/fixture-decide';

function nextProviderStatus(request: M2DecideCallRequest): 'decided' | 'declined' | 'aborted' {
	const { answer } = request;
	switch (answer.kind) {
		case 'providerApproval':
		case 'providerToolRequest':
			return answer.effect === 'allow'
				? 'decided'
				: answer.effect === 'abort'
					? 'aborted'
					: 'declined';
		case 'providerQuestion':
			return answer.decision === 'submit'
				? 'decided'
				: answer.decision === 'abort'
					? 'aborted'
					: 'declined';
		default:
			return answer satisfies never;
	}
}

function postDecision(body: M2DecideCallRequest | ApprovalsSessionDecisionPost): void {
	void fetch(fixtureDecisionPath, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	});
}

/** Text nodes made only of digits under `element`, in document order. */
function digitTextNodes(element: Element): readonly Text[] {
	const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
	const found: Text[] = [];
	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
		if (node instanceof Text && /^\d+$/u.test(node.data.trim())) found.push(node);
	}
	return found;
}

function tabCount(tabs: readonly Element[], label: string): number | null {
	const tab = tabs.find((candidate) => candidate.textContent?.trim().startsWith(`${label} (`));
	const match = /\((\d+)\)/u.exec(tab?.textContent ?? '');
	return match?.[1] === undefined ? null : Number(match[1]);
}

/**
 * The known-wrong build: keeps the Decided tab showing (All − Waiting + 1). Idempotent, so the
 * observer settles after its own write.
 */
function skewDecidedTabCount(root: HTMLElement): () => void {
	const apply = (): void => {
		const tabs = [...root.querySelectorAll('[role="tab"]')];
		const waiting = tabCount(tabs, 'Waiting');
		const all = tabCount(tabs, 'All');
		const decidedTab = tabs.find((tab) => tab.textContent?.trim().startsWith('Decided ('));
		if (waiting === null || all === null || decidedTab === undefined) return;
		const skewed = String(all - waiting + 1);
		const digits = digitTextNodes(decidedTab)[0];
		if (digits !== undefined && digits.data !== skewed) digits.data = skewed;
	};
	const observer = new MutationObserver(apply);
	observer.observe(root, { subtree: true, childList: true, characterData: true });
	apply();
	return (): void => {
		observer.disconnect();
	};
}

function ApprovalsSurfaceApp(props: { readonly fault: string | null }): React.ReactElement {
	const [requests, setRequests] = React.useState<readonly ApprovalRequestRecord[]>(
		approvalsFixtureProviderRequests,
	);
	const [sessionActions, setSessionActions] = React.useState<
		readonly SessionActionApprovalCardRecord[]
	>(approvalsFixtureSessionActions);
	const [decisionCount, setDecisionCount] = React.useState(0);
	const operationCounter = React.useRef(0);
	const rootRef = React.useRef<HTMLDivElement | null>(null);

	const pendingCount =
		requests.filter((record) => !isTerminalApprovalStatus(record.status)).length +
		sessionActions.filter((record) => record.status === 'waiting').length;

	React.useEffect(() => {
		const root = rootRef.current;
		if (props.fault !== 'wrong-count' || decisionCount === 0 || root === null) return undefined;
		return skewDecidedTabCount(root);
	}, [props.fault, decisionCount]);

	const decideProvider = (payload: M2DecideCallRequest): void => {
		const nextStatus = nextProviderStatus(payload);
		setRequests((previous) =>
			previous.map((record) => {
				if (record.requestId !== payload.requestId) return record;
				if (record.kind === 'providerApproval' && payload.answer.kind === 'providerApproval') {
					return { ...record, status: nextStatus, chosenOptionId: payload.answer.optionId };
				}
				return { ...record, status: nextStatus };
			}),
		);
		setDecisionCount((count) => count + 1);
		postDecision(payload);
	};

	const decideSessionAction = (
		requestId: string,
		decision: SessionActionApprovalDecision,
	): void => {
		setSessionActions((previous) =>
			previous.map((record) =>
				record.requestId === requestId && record.status === 'waiting'
					? { ...record, status: decision === 'approve' ? 'approved' : 'declined' }
					: record,
			),
		);
		setDecisionCount((count) => count + 1);
		postDecision({ kind: 'sessionAction', requestId, decision });
	};

	return (
		<div ref={rootRef} data-fixture-surface="approvals">
			<SwitchboardShell
				organizationName="staging"
				activeRoute="approvals"
				pendingApprovalCount={pendingCount}
				visibleRoutes={['approvals']}
				account={{ name: 'Operator', email: 'operator@example.invalid', roleLabel: 'Owner' }}
				onSelectRoute={(): void => undefined}
				onSignOut={(): void => undefined}
			>
				<div className="flex min-w-0 flex-col gap-6">
					<M2ApprovalsInboxView
						organizationId={approvalsFixtureOrganizationId}
						organizationName="staging"
						requests={requests}
						sessionActions={{
							requests: sessionActions,
							busyRequestIds: new Set<string>(),
							onDecide: decideSessionAction,
						}}
						allowAbort={false}
						nextOperationId={(): string => {
							operationCounter.current += 1;
							return `op-bombadil-${String(operationCounter.current)}`;
						}}
						onDecide={decideProvider}
					/>
					<section aria-label="Machine logins">
						<ApprovalsHomeView
							organizationName="staging"
							canApproveMachines
							pendingLogins={[{ userCode: 'WDJB-MJHT', machineLabel: 'mac-studio-01' }]}
						/>
					</section>
				</div>
			</SwitchboardShell>
		</div>
	);
}

const mountPoint = document.getElementById('switchboard-root');
if (mountPoint !== null) {
	const fault = new URLSearchParams(window.location.search).get('fault');
	createRoot(mountPoint).render(<ApprovalsSurfaceApp fault={fault} />);
}
