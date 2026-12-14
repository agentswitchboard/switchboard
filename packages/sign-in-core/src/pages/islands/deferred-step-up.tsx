/** @jsxImportSource react */
import * as React from 'react';

import type { StepUpConfirmationProps } from './organization-admin-step-up';

const Confirmation = React.lazy(async () => ({
	default: (await import('./organization-admin-step-up')).StepUpConfirmation,
}));
export function DeferredStepUpConfirmation(props: StepUpConfirmationProps): React.ReactElement {
	return (
		<React.Suspense fallback={null}>
			<Confirmation {...props} />
		</React.Suspense>
	);
}
