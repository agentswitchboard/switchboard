/** @jsxImportSource react */
import { ChunkErrorBoundary, lazyChunk } from '@agent-collaboration/switchboard-ui';
import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Suspense, type ReactElement } from 'react';

import type { StepUpConfirmationProps } from './organization-admin-step-up';

const Confirmation = lazyChunk(async () => ({
	default: (await import('./organization-admin-step-up')).StepUpConfirmation,
}));
export function DeferredStepUpConfirmation(props: StepUpConfirmationProps): ReactElement {
	return (
		<ChunkErrorBoundary
			onRetry={Confirmation.retry}
			onFailure={() => {
				Confirmation.retry();
				props.finish(false);
			}}
		>
			<Suspense
				fallback={
					<div role="dialog" aria-label={props.heading ?? 'Confirm your identity'} aria-busy="true">
						<span role="status">Loading confirmation…</span>
						<Button type="button" variant="ghost" onClick={() => props.finish(false)}>
							Cancel
						</Button>
					</div>
				}
			>
				<Confirmation {...props} />
			</Suspense>
		</ChunkErrorBoundary>
	);
}
