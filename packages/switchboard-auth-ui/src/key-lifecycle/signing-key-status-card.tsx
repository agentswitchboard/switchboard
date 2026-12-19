import { ArmedActionButton } from '@agent-collaboration/switchboard-ui/ui/armed-action-button';
import { Card } from '@agent-collaboration/switchboard-ui/ui/card';
import { KeyRoundIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import { KeyScopeHeading, RefreshKeyStatus } from './key-lifecycle-status-card';
import {
	evaluateSigningKeyStageEligibility,
	type SigningKeyLifecycleSummary,
} from './signing-key-model';
import type { SigningKeyLifecyclePanelProps } from './signing-key-panel-content';

export function SigningKeyStatusCard(
	props: SigningKeyLifecyclePanelProps & { readonly summary: SigningKeyLifecycleSummary },
): ReactElement {
	const { summary, operation, authority } = props;
	const stage = evaluateSigningKeyStageEligibility(summary, authority, operation);
	const active = summary.keys.find((item) => item.kid === summary.activeKid);
	return (
		<Card padding="md">
			<div className="flex min-w-0 flex-col gap-4">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<KeyScopeHeading scope={summary.scope} />
					<RefreshKeyStatus onRefresh={props.onRefresh} />
				</div>
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="flex min-w-0 flex-1 flex-col gap-1">
						<h3 className="text-sm font-semibold text-foreground">
							{active
								? 'Active key'
								: summary.keys.length
									? 'No active signing key'
									: 'No signing keys yet'}
						</h3>
						{active ? (
							<span className="font-mono text-sm wrap-anywhere">
								{active.shortKid} · {active.algorithm}
							</span>
						) : null}
						<p className="text-xs text-muted-foreground">{summary.custodySummary}</p>
					</div>
					<ArmedActionButton
						key={summary.activeKid}
						icon={<KeyRoundIcon aria-hidden="true" />}
						label={summary.keys.length ? 'Stage next key' : 'Stage first key'}
						armedLabel="Confirm stage"
						pendingLabel="Staging…"
						confirmedLabel="Staged"
						armDelayMs={props.armDelayMs ?? 500}
						pending={operation.kind === 'staging'}
						disabled={!stage.allowed}
						onConfirm={(): void => props.onAction({ operation: 'stage' })}
					/>
				</div>
				<div className="flex flex-wrap justify-between gap-2 border-t border-border-subtle pt-3 text-xs text-muted-foreground">
					<span>
						{!stage.allowed && authority.kind === 'can_manage'
							? stage.reason
							: 'Stage a key, wait for propagation, then activate it.'}
					</span>
					<span className="tabular-nums">Updated {summary.lastUpdatedLabel}</span>
				</div>
			</div>
		</Card>
	);
}
