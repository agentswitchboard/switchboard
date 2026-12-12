/** @jsxImportSource react */
import type { AgentTaskMemory } from '@agent-collaboration/switchboard-genui';
import { SwitchboardShell, WorkbenchShell } from '@agent-collaboration/switchboard-ui';
import * as React from 'react';

import type { SignedInNavigationState } from '#sign-in-core/contracts/sign-in-navigation';
import type { AgentAskTransport } from '#sign-in-core/pages/islands/agent-surface/agent-ask-transport';
import { AgentSurfaceHost } from '#sign-in-core/pages/islands/agent-surface/agent-surface-host';
import { useAgentSurfaceWorkbenchSlots } from '#sign-in-core/pages/islands/agent-surface/agent-surface-workbench-bridge';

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
	readonly page?: 'approvals' | 'workbench';
	readonly isTargetAvailable?: (targetRef: string) => boolean;
	readonly taskMemory?: AgentTaskMemory;
}

/** A signed-in page inside the real shell, with the unmounted agent surface host around it. */
export function AgentSurfaceHostHarness(props: AgentSurfaceHostHarnessProps): React.ReactElement {
	return (
		<AgentSurfaceHost
			navigation={props.navigation}
			onSendAsk={props.transport}
			onNavigate={props.onNavigate}
			createId={props.createId}
			cardTitleFor={(): string => 'New workspace'}
			fieldLabelFor={(_cardKind, fieldId): string => FIELD_LABELS[fieldId] ?? fieldId}
			{...(props.isTargetAvailable === undefined
				? {}
				: { isTargetAvailable: props.isTargetAvailable })}
			{...(props.taskMemory === undefined ? {} : { taskMemory: props.taskMemory })}
		>
			{(slots): React.ReactNode => (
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
			)}
		</AgentSurfaceHost>
	);
}
