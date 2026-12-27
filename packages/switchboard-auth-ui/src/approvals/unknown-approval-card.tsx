import { CircleHelpIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import type { ApprovalDetailsInteraction } from './approval-card-details';
import type { ApprovalRequestRecord } from './approval-schema';
import { unknownApprovalWords } from './approval-status-presentation';
import { ProviderRequestCardFrame } from './provider-request-card-frame';

/** A request of a kind this page does not know: it says so, and offers nothing to decide. */
export function UnknownApprovalCard(
	props: ApprovalDetailsInteraction & {
		readonly request: Extract<ApprovalRequestRecord, { readonly kind: 'unknownApproval' }>;
		readonly onSelectWorkspace?: (workspaceId: string) => void;
	},
): ReactElement {
	return (
		<ProviderRequestCardFrame
			{...props}
			waiting={{ heading: 'Unsupported request', Icon: CircleHelpIcon }}
			summary={unknownApprovalWords}
			collapsePhase="steady"
			actions={null}
		>
			<div className="flex min-w-0 flex-col gap-1.5">
				<p className="text-base font-semibold tracking-tight wrap-anywhere text-foreground">
					{unknownApprovalWords}
				</p>
				{props.metaLine}
				<p className="font-mono text-xs break-all text-faint-foreground">
					{props.request.requestId}
				</p>
			</div>
		</ProviderRequestCardFrame>
	);
}
