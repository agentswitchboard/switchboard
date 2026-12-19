import { FleetSetupRetryView } from '@agent-collaboration/switchboard-auth-ui/ceremony';
import { useState, type ReactElement } from 'react';
import { z } from 'zod';

import { organizationSetupPendingMessage } from '#sign-in-core/pages/owner-page';
const retryProvisioningResponseSchema = z.object({
	kind: z.string(),
});

export function FleetSetupRetryCard(props: {
	readonly organizationId: string;
	readonly initialState: 'settingUp' | 'ready';
}): ReactElement {
	const [ready, setReady] = useState(props.initialState === 'ready');
	const [message, setMessage] = useState(
		props.initialState === 'ready' ? 'Ready' : organizationSetupPendingMessage,
	);
	const [retrying, setRetrying] = useState(false);

	async function handleRetry(): Promise<void> {
		if (retrying) return;
		setRetrying(true);
		try {
			const response = await fetch('/api/auth/organization/retry-provisioning', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ organizationId: props.organizationId }),
			});
			const parsed = retryProvisioningResponseSchema.safeParse(
				await response.json().catch((): null => null),
			);
			if (response.ok && parsed.success && parsed.data.kind === 'ready') {
				setReady(true);
				setMessage('Ready');
			} else {
				setMessage(
					"Switchboard still hasn't finished setting up your organization. Try again shortly.",
				);
			}
		} catch {
			setMessage("Switchboard couldn't be reached. Try again shortly.");
		} finally {
			setRetrying(false);
		}
	}

	return (
		<FleetSetupRetryView
			organizationId={props.organizationId}
			message={message}
			ready={ready}
			retrying={retrying}
			onRetry={(): void => {
				void handleRetry();
			}}
		/>
	);
}
