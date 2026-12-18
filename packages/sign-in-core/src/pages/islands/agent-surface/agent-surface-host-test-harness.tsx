/** @jsxImportSource react */
import type {
	SwitchboardCardKindId,
	ComposerDestination,
	SwitchboardSection,
	DetailDrawerSize,
} from '@agent-collaboration/switchboard-auth-ui/catalog';
import {
	createTaskStreamAssembler,
	type AgentTaskMemory,
} from '@agent-collaboration/switchboard-genui';
import { SwitchboardShell, WorkbenchShell } from '@agent-collaboration/switchboard-ui';
import * as React from 'react';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import type {
	AgentAskTransport,
	AgentAskRequest,
	AgentAskStreamEvent,
} from '#sign-in-core/pages/islands/agent-surface/agent-ask-transport';
import { AgentSurfaceHost } from '#sign-in-core/pages/islands/agent-surface/agent-surface-host';
import { useAgentSurfaceWorkbenchSlots } from '#sign-in-core/pages/islands/agent-surface/agent-surface-workbench-bridge';
import type { PersonLinkCallPorts } from '#sign-in-core/pages/islands/organization-admin-calls';

import type { AgentSurfaceShellSlots } from './agent-surface-slots';
import { DeferredAgentSurface } from './deferred-agent-surface';
import {
	AgentLocationProvider,
	AgentPageLocation,
	type PublishedAgentLocationInput,
} from './use-agent-location';

const FIELD_LABELS: Readonly<Record<string, string>> = {
	name: 'Name',
	description: 'Description',
};

function ApprovalsPage(): React.ReactElement {
	const [opened, setOpened] = React.useState(0);
	return (
		<div className="flex flex-col gap-3">
			<input aria-label="Filter approvals" defaultValue="pending" />
			<button
				type="button"
				onClick={(): void => {
					setOpened((count) => count + 1);
				}}
			>
				Open approval
			</button>
			<output data-test-approvals-opened="">{opened}</output>
		</div>
	);
}

function WorkbenchPage(): React.ReactElement {
	const agentSlots = useAgentSurfaceWorkbenchSlots();
	return (
		<WorkbenchShell
			list={<p>Threads</p>}
			reader={<p>Reader content</p>}
			inspector={<p>Inspector content</p>}
			hasSelection={false}
			{...agentSlots}
		/>
	);
}

export interface AgentSurfaceHostHarnessProps {
	readonly navigation: SignedInNavigationState;
	readonly transport: AgentAskTransport;
	readonly onNavigate: (href: string) => void;
	readonly createId: () => string;
	readonly deferred?: boolean;
	readonly loadHost?: () => Promise<{ default: typeof AgentSurfaceHost }>;
	readonly publication?: PublishedAgentLocationInput;
	readonly page?: 'approvals' | 'workbench';
	readonly isTargetAvailable?: (targetRef: string) => boolean;
	readonly taskMemory?: AgentTaskMemory;
	readonly personLink?: PersonLinkCallPorts;
}

/** A signed-in page inside the real shell, with the unmounted agent surface host around it. */
export function AgentSurfaceHostHarness(props: AgentSurfaceHostHarnessProps): React.ReactElement {
	const renderShell = (slots: AgentSurfaceShellSlots): React.ReactNode => (
		<SwitchboardShell
			organizationName={props.navigation.activeOrganization.organizationName}
			activeRoute="approvals"
			account={{ name: 'Avery', email: 'avery@example.invalid', roleLabel: 'Owner' }}
			onSelectRoute={(): void => {}}
			onSignOut={(): void => {}}
			{...slots}
		>
			{props.page === 'workbench' ? <WorkbenchPage /> : <ApprovalsPage />}
		</SwitchboardShell>
	);
	if (props.deferred)
		return (
			<DeferredAgentSurface
				navigation={props.navigation}
				onNavigate={props.onNavigate}
				onSendAsk={props.transport}
				{...(props.loadHost ? { loadHost: props.loadHost } : {})}
			>
				{renderShell}
			</DeferredAgentSurface>
		);
	return (
		<AgentLocationProvider>
			{props.publication ? <AgentPageLocation {...props.publication} /> : null}
			<AgentSurfaceHost
				knownPasskeys={[{ id: 'pk-yubikey-01', label: 'Build key' }]}
				navigation={props.navigation}
				onSendAsk={props.transport}
				{...(props.personLink ? { personLink: props.personLink } : {})}
				onNavigate={props.onNavigate}
				createId={props.createId}
				cardTitleFor={(): string => 'New workspace'}
				fieldLabelFor={(_cardKind, fieldId): string => FIELD_LABELS[fieldId] ?? fieldId}
				{...(props.isTargetAvailable === undefined
					? {}
					: { isTargetAvailable: props.isTargetAvailable })}
				{...(props.taskMemory === undefined ? {} : { taskMemory: props.taskMemory })}
			>
				{renderShell}
			</AgentSurfaceHost>
		</AgentLocationProvider>
	);
}

export interface ScriptedAnswer {
	readonly request: AgentAskRequest;
	readonly signal: AbortSignal;
	readonly push: (event: AgentAskStreamEvent) => void;
	readonly deliveredCount: () => number;
	readonly finished: Promise<void>;
}
export function createScriptedTransport(
	options: {
		readonly deliverAfterAbort?: boolean;
		readonly mode?: 'show' | 'propose' | 'detail-drawer' | 'clarify';
	} = {},
): {
	readonly transport: AgentAskTransport;
	readonly answers: ScriptedAnswer[];
} {
	const deliverAfterAbort = options.deliverAfterAbort === true;
	const answers: ScriptedAnswer[] = [];
	const transport: AgentAskTransport = (request, signal, progress) => {
		const result = Promise.withResolvers<Awaited<ReturnType<AgentAskTransport>>>();
		const stream = createTaskStreamAssembler<
			SwitchboardCardKindId,
			ComposerDestination,
			SwitchboardSection,
			DetailDrawerSize
		>(request.draft !== null);
		stream.applyFrame({
			type: 'root',
			mode: options.mode ?? 'propose',
			drawerSize: options.mode === 'detail-drawer' ? 'md' : null,
		});
		let delivered = 0;
		if (!deliverAfterAbort)
			signal.addEventListener('abort', () => result.resolve({ kind: 'aborted' }), { once: true });
		answers.push({
			request,
			signal,
			deliveredCount: () => delivered,
			finished: result.promise.then(() => undefined),
			push: (event) => {
				if (signal.aborted && !deliverAfterAbort) return;
				const applied = stream.applyFrame(event);
				if (!applied.ok) throw new Error(applied.error.message);
				delivered += 1;
				if (applied.partialView) progress(applied.partialView);
				const answer = stream.completedAnswer();
				if (answer) result.resolve({ kind: 'complete', answer, frameCount: delivered + 1 });
			},
		});
		return result.promise;
	};
	return { transport, answers };
}
