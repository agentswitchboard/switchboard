import { Alert, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import type { ReactElement } from 'react';

import type { KeyLifecycleAuthority } from './key-lifecycle-model';
import { RefreshKeyStatus } from './key-lifecycle-status-card';
import {
	sortSigningKeys,
	type SigningKeyViewState,
	type SigningKeyOperationState,
	type SigningKeyAction,
} from './signing-key-model';
import { SigningKeyRow } from './signing-key-row';
import { SigningKeyStatusCard } from './signing-key-status-card';

export interface SigningKeyLifecyclePanelProps {
	readonly mode: 'signing';
	readonly view: SigningKeyViewState;
	readonly operation: SigningKeyOperationState;
	readonly authority: KeyLifecycleAuthority;
	readonly notice?: string | null;
	readonly securityHref?: string;
	readonly securityLinkLabel?: string;
	readonly armDelayMs?: number;
	readonly onRefresh: () => void;
	readonly onAction: (action: SigningKeyAction) => void;
}

export function SigningKeyPanelContent(props: SigningKeyLifecyclePanelProps): ReactElement {
	const { view, operation, authority } = props;
	return (
		<section className="flex min-w-0 flex-col gap-5 wrap-anywhere">
			<div className="flex flex-col gap-1">
				<h2 className="text-xl font-semibold tracking-tight text-foreground">Signing keys</h2>
				<p className="text-sm text-muted-foreground">
					These keys sign workspace access tickets. Each change requires a fresh passkey
					confirmation.
				</p>
			</div>
			{authority.kind !== 'can_manage' ? (
				<Alert variant="warning">
					<AlertDescription>
						{authority.reason}{' '}
						{props.securityHref ? (
							<a href={props.securityHref} className="font-medium underline">
								{props.securityLinkLabel ?? 'Open Security'}
							</a>
						) : null}
					</AlertDescription>
				</Alert>
			) : null}
			{props.notice ? (
				<Alert role="status" variant="info">
					{props.notice}
				</Alert>
			) : null}
			{operation.kind === 'failed' ? (
				<Alert variant="destructive">{operation.message}</Alert>
			) : null}
			{operation.kind === 'succeeded' ? (
				<Alert role="status" variant="positive">
					{operation.summary}
				</Alert>
			) : null}
			{view.kind === 'loading' ? (
				<div role="status" aria-label="Loading signing keys">
					<Skeleton size="block" />
				</div>
			) : view.kind === 'unavailable' ? (
				<Alert variant="destructive">
					<AlertDescription>{view.message}</AlertDescription>
					<RefreshKeyStatus onRefresh={props.onRefresh} />
				</Alert>
			) : (
				<>
					<SigningKeyStatusCard {...props} summary={view.summary} />
					{view.kind === 'ready' ? (
						<Card padding="md">
							<ul className="divide-y divide-border-subtle" aria-label="Signing key history">
								{sortSigningKeys(view.summary.keys).map((item) => (
									<SigningKeyRow
										{...props}
										item={item}
										key={JSON.stringify([item.kid, item.status, item.lifecycleGeneration])}
									/>
								))}
							</ul>
						</Card>
					) : null}
				</>
			)}
		</section>
	);
}
