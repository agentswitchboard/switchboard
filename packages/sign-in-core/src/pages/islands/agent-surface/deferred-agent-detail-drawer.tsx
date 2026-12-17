/** @jsxImportSource react */
import type { SwitchboardComposerCallbacks } from '@agent-collaboration/switchboard-auth-ui/registry';
import { DetailDrawerHost } from '@agent-collaboration/switchboard-genui/detail-drawer';
import { useRef, type ReactElement, type RefObject } from 'react';

import type { AgentDetailDrawerState } from './agent-surface-lifecycle';
import { AgentAnswerSections } from './agent-surface-panels';

export default function DeferredAgentDetailDrawer(props: {
	readonly activeItem: AgentDetailDrawerState | null;
	readonly activeCardKind: string | null;
	readonly callbacks: SwitchboardComposerCallbacks;
	readonly onClose: () => void;
	readonly detailsButtonRef: RefObject<HTMLButtonElement | null>;
	readonly portalNode: HTMLElement | null;
}): ReactElement {
	const escalateFocusPendingRef = useRef(false);
	const removal = props.activeCardKind === 'removePasskey';
	return (
		<DetailDrawerHost<AgentDetailDrawerState>
			activeItem={props.activeItem}
			onClose={props.onClose}
			getTitle={(item) => item.title}
			getDescription={(item) => item.replyText}
			getSize={(item) => item.size}
			renderBody={(item) => (
				<div data-agent-detail-drawer="host" className="flex flex-col gap-3">
					<AgentAnswerSections sections={item.sections} callbacks={props.callbacks} />
				</div>
			)}
			getEscalateAction={(item) =>
				item.hasDraftCard && props.activeCardKind !== null
					? {
							label: removal ? 'Review removal' : 'Review draft',
							destructive: removal,
							onEscalate: () => {
								escalateFocusPendingRef.current = true;
							},
						}
					: null
			}
			finalFocus={() => {
				if (!escalateFocusPendingRef.current) return props.detailsButtonRef.current ?? true;
				escalateFocusPendingRef.current = false;
				return (
					props.portalNode?.querySelector<HTMLElement>(
						'[data-agent-task-card] :is(input:not([type="hidden"]),textarea,select,button):enabled',
					) ?? true
				);
			}}
		/>
	);
}
