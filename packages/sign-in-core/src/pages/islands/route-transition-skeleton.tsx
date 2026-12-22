import { Skeleton } from '@agent-collaboration/switchboard-ui/ui/skeleton';
import type { ReactElement } from 'react';

export function RouteTransitionSkeleton({
	label = 'Loading page…',
}: {
	readonly label?: string;
}): ReactElement {
	return (
		<div role="status" className="flex min-w-0 flex-col gap-4 p-4">
			<span className="sr-only">{label}</span>
			<Skeleton size="md" />
			<Skeleton size="block" />
			<Skeleton size="row" />
		</div>
	);
}
