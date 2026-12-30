import { Alert, AlertDescription, Button, Spinner } from '@agent-collaboration/switchboard-ui';
import { TopbarRefreshButton } from '@agent-collaboration/switchboard-ui/shell';
import { ChevronDownIcon, ClockIcon } from 'lucide-react';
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
	/** Defaults to session approvals. */
	readonly label?: string;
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
				{props.loading ? 'Loading more…' : (props.label ?? 'Load more session approvals')}
			</Button>
		</div>
	);
}

export function RefreshApprovals(props: {
	readonly iconOnly?: boolean;

	readonly refreshing: boolean;
	readonly onRefresh: () => void;
}): ReactElement {
	return <TopbarRefreshButton {...props} />;
}

export function TimedPassesButton(props: {
	readonly compact?: boolean;
	readonly onOpen: () => void;
}): ReactElement {
	return (
		<Button
			type="button"
			variant="outline"
			size={props.compact ? 'phone-control-label' : 'sm'}
			phoneHitbox
			data-sb-timed-passes-trigger=""
			aria-haspopup="dialog"
			onClick={props.onOpen}
		>
			<ClockIcon className="size-3.5 shrink-0" aria-hidden="true" />
			{props.compact ? 'Passes' : 'Timed passes'}
		</Button>
	);
}
