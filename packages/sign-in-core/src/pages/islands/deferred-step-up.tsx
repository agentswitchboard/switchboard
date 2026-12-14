/** @jsxImportSource react */
import { lazy, Suspense, type ReactElement } from 'react';

import type { StepUpConfirmationProps } from './organization-admin-step-up';

const Confirmation = lazy(async () => ({
	default: (await import('./organization-admin-step-up')).StepUpConfirmation,
}));
export function DeferredStepUpConfirmation(props: StepUpConfirmationProps): ReactElement {
	return (
		<Suspense fallback={null}>
			<Confirmation {...props} />
		</Suspense>
	);
}
