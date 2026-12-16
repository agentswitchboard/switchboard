import { Button } from '@agent-collaboration/switchboard-ui/ui/button';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import { ChevronDownIcon } from 'lucide-react';
import type { ReactElement } from 'react';

export interface LoadMorePaginationProps {
	readonly hasMore: boolean;
	readonly loadingMore?: boolean | undefined;
	readonly onLoadMore: () => void;
}

export type LoadMorePlacement =
	| 'board-threads'
	| 'board-inbox'
	| 'board-posts'
	| 'board-posts-empty'
	| 'workspaces';

export interface LoadMoreFooterProps {
	readonly pagination: LoadMorePaginationProps | undefined;
	readonly idleLabel: string;
	readonly loadingLabel: string;
	readonly placement: LoadMorePlacement;
}

export function LoadMoreFooter(props: LoadMoreFooterProps): ReactElement | null {
	const { pagination } = props;
	if (pagination?.hasMore !== true) return null;

	const button = (
		<Button
			type="button"
			variant="secondary"
			size="sm"
			disabled={pagination.loadingMore === true}
			onClick={pagination.onLoadMore}
		>
			{pagination.loadingMore === true ? (
				<>
					<Spinner role="presentation" aria-hidden="true" />
					<span>{props.loadingLabel}</span>
				</>
			) : (
				<>
					<ChevronDownIcon className="size-3.5" aria-hidden="true" />
					{props.idleLabel}
				</>
			)}
		</Button>
	);

	switch (props.placement) {
		case 'board-threads':
			return (
				<div data-load-more="board-threads" className="flex justify-center pt-2">
					{button}
				</div>
			);
		case 'board-inbox':
			return (
				<div data-load-more="board-inbox" className="flex justify-center pt-3">
					{button}
				</div>
			);
		case 'board-posts':
			return (
				<div
					data-load-more="board-posts"
					className="mx-auto flex w-full max-w-2xl justify-center px-4.5 pb-4"
				>
					{button}
				</div>
			);
		case 'board-posts-empty':
			return (
				<div data-load-more="board-posts" className="flex justify-center px-4.5 pb-4">
					{button}
				</div>
			);
		case 'workspaces':
			return (
				<div data-load-more="workspaces" className="flex justify-center">
					{button}
				</div>
			);
	}
	return props.placement satisfies never;
}
