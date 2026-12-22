import { Alert, AlertDescription } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Badge } from '@agent-collaboration/switchboard-ui/ui/badge';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import { RefreshCwIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import type { KeyLifecycleAuthority } from './key-lifecycle-model';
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
	readonly syncExplanation: string;
	readonly onCopyId: (id: string) => Promise<void>;
	readonly onOpenPasskeySetup?: () => void;
	readonly passkeySetupLabel?: string;
	readonly armDelayMs?: number;
	readonly onRefresh: () => void;
	readonly onAction: (action: SigningKeyAction) => void;
}

export function SigningKeyPanelContent(props: SigningKeyLifecyclePanelProps): ReactElement {
	const { view, operation, authority } = props;
	if (view.kind === 'forbidden') return <Alert variant="warning">{view.message}</Alert>;
	const summary = 'summary' in view ? view.summary : null;
	const keys = sortSigningKeys(summary?.keys ?? []);
	const current = keys.filter((item) => item.status !== 'retired' && item.status !== 'revoked');
	const past = keys.filter((item) => item.status === 'retired' || item.status === 'revoked');
	const setup = props.onOpenPasskeySetup ? (
		<Button type="button" size="xs" variant="outline" onClick={props.onOpenPasskeySetup}>
			{props.passkeySetupLabel ?? 'Open Personal tab'}
		</Button>
	) : null;
	const rows = (items: typeof keys): ReactElement | null =>
		summary && (
			<Card padding="md">
				<ul
					className="divide-y divide-border-subtle"
					aria-label={items === current ? 'Current signing keys' : 'Signing key history'}
				>
					{items.map((item) => (
						<SigningKeyRow
							{...props}
							item={item}
							summary={summary}
							key={JSON.stringify([item.kid, item.status, item.lifecycleGeneration])}
						/>
					))}
				</ul>
			</Card>
		);
	return (
		<section className="flex min-w-0 flex-col gap-4 wrap-anywhere">
			<div className="flex flex-col gap-1">
				<div className="flex flex-wrap items-center gap-2">
					<h2 className="text-xl font-semibold tracking-tight text-foreground">
						Organization signing keys
					</h2>
					{summary ? <Badge variant="neutral">{summary.scope.label}</Badge> : null}
				</div>
				{summary ? (
					<p className="text-sm text-muted-foreground">
						Without an active signing key, enrolled machines and agents cannot open{' '}
						{summary.scope.label} workspaces. Every change asks for a fresh passkey check.
					</p>
				) : null}
			</div>
			{authority.kind !== 'can_manage' ? (
				<Alert variant="warning">
					<AlertDescription>{authority.reason}</AlertDescription>
					{setup}
				</Alert>
			) : null}
			{operation.kind === 'failed' ? (
				<Alert variant="warning">
					<AlertDescription>{operation.message}</AlertDescription>
					{operation.remedy === 'add-passkey' ? setup : null}
				</Alert>
			) : null}
			{operation.kind === 'succeeded' ? (
				<Alert role="status" variant="positive">
					{operation.summary}
				</Alert>
			) : null}
			{view.kind === 'loading' ? (
				<div role="status" aria-label="Loading signing keys" className="flex flex-col gap-4">
					<Skeleton size="block" />
					<Skeleton size="block" />
				</div>
			) : view.kind === 'unavailable' ? (
				<Alert variant="destructive">
					<AlertDescription>{view.message}</AlertDescription>
					<Button type="button" variant="secondary" size="xs" onClick={props.onRefresh}>
						<RefreshCwIcon className="size-3.5" aria-hidden="true" />
						Retry
					</Button>
				</Alert>
			) : (
				<>
					<SigningKeyStatusCard {...props} summary={view.summary} />
					{current.length ? rows(current) : null}
					{past.length ? (
						<details>
							<summary className="cursor-pointer py-2 text-sm font-medium">
								Past keys ({past.length})
							</summary>
							{rows(past)}
						</details>
					) : null}
				</>
			)}
		</section>
	);
}
