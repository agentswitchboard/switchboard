import { Alert, AlertDescription, Button, Spinner } from '@agent-collaboration/switchboard-ui';
import { cn } from 'cn';
import { ChevronDownIcon, RefreshCwIcon } from 'lucide-react';
import type { ReactElement } from 'react';

export function ApprovalsWorkbenchStatus(props: {
	readonly message: string | null;
	readonly historyWarning: string | null;
	readonly moreWaiting: string | null;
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
		<div data-sb-action-footer="" className="mt-3">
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
	readonly iconOnly?: boolean;
	readonly compactOnPhone?: boolean;
	readonly refreshing: boolean;
	readonly onRefresh: () => void;
}): ReactElement {
	if (props.iconOnly) {
		return (
			<Button
				type="button"
				variant="topbar-control"
				size="phone-control"
				phoneHitbox
				disabled={props.refreshing}
				onClick={props.onRefresh}
			>
				<RefreshCwIcon
					className={cn('size-4', props.refreshing && 'animate-spin motion-reduce:animate-none')}
					aria-hidden="true"
				/>
				<span className="sr-only">Refresh</span>
			</Button>
		);
	}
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
