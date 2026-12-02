import { buttonVariants, Card, CeremonyHeader } from '@agent-collaboration/switchboard-ui';
import { ShieldCheckIcon } from 'lucide-react';
import type { ReactElement } from 'react';

import type { OAuthWaitingForAccessModel } from '../contracts.js';

export function WaitingForAccessView(props: {
	readonly model: OAuthWaitingForAccessModel;
}): ReactElement {
	return (
		<div className="flex flex-col gap-5">
			<p className="text-xs font-medium text-faint-foreground">
				Signed in as {props.model.emailAddress ?? 'Authenticated Access user'}
			</p>
			<CeremonyHeader
				icon={<ShieldCheckIcon className="size-5" aria-hidden="true" />}
				title="Waiting for access"
				description="You’re signed in. Your organization owner still needs to set up your access."
			/>
			<Card padding="md">
				<div className="flex flex-col gap-4">
					<p className="text-sm text-muted-foreground">
						No agents or accounts are available to you yet. Contact the person who invited you.
					</p>
					<div className="flex flex-col">
						<a href="/oauth/auth/start" className={buttonVariants({ size: 'lg' })}>
							Check access again
						</a>
					</div>
				</div>
			</Card>
			<p className="text-xs text-faint-foreground">
				Signing in does not give agents access to your Gmail or Drive. You choose that separately.
			</p>
		</div>
	);
}
