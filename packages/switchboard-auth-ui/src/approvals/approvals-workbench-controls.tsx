import {
	Alert,
	AlertDescription,
	Button,
	Skeleton,
	Spinner,
} from '@agent-collaboration/switchboard-ui';
import { ChevronDownIcon, RefreshCwIcon } from 'lucide-react';
import type { ReactElement } from 'react';

export function ApprovalsWorkbenchStatus(props: {
	readonly message: string | null;
	readonly historyWarning: string | null;
	readonly moreWaiting: string | null;
	readonly loading: boolean;
}): ReactElement {
	return (
		<>
			<div
				role="status"
				aria-live="polite"
				data-sb-live-approvals-status=""
				className="flex flex-col gap-2 empty:hidden"
			>
				{[props.message, props.historyWarning].map((message) =>
					message === null ? null : (
						<Alert key={message} variant="warning">
							<AlertDescription>{message}</AlertDescription>
						</Alert>
					),
				)}
			</div>
			{props.loading ? (
				<div
					role="region"
					aria-label="Loading approvals"
					aria-busy="true"
					className="flex flex-col gap-3"
				>
					<Skeleton size="lg" />
					<Skeleton size="block" />
					<Skeleton size="block" />
				</div>
			) : null}
			{props.moreWaiting === null ? null : (
				<div data-sb-live-approvals-more-waiting="">
					<Alert variant="warning">
						<AlertDescription>{props.moreWaiting}</AlertDescription>
					</Alert>
				</div>
			)}
		</>
	);
}

export function LoadMoreSessionApprovals(props: {
	readonly loading: boolean;
	readonly onLoad: () => void;
}): ReactElement {
	return (
		<div className="mt-3">
			<Button
				type="button"
				size="xs"
				variant="secondary"
				disabled={props.loading}
				onClick={props.onLoad}
			>
				{props.loading ? <Spinner /> : <ChevronDownIcon className="size-3.5" aria-hidden="true" />}
				{props.loading ? 'Loading more…' : 'Load more session approvals'}
			</Button>
		</div>
	);
}

export function RefreshApprovals(props: {
	readonly compactOnPhone?: boolean;
	readonly refreshing: boolean;
	readonly onRefresh: () => void;
}): ReactElement {
	return (
		<Button
			type="button"
			size={props.compactOnPhone ? 'xs' : 'sm'}
			variant="secondary"
			disabled={props.refreshing}
			onClick={props.onRefresh}
		>
			<RefreshCwIcon className="size-3.5" aria-hidden="true" />
			<span className={props.compactOnPhone ? 'max-sm:sr-only' : undefined}>Refresh</span>
		</Button>
	);
}
