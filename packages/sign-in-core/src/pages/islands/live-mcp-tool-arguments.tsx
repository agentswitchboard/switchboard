/** @jsxImportSource react */
import type {
	PortalArgumentsReader,
	PortalArgumentsState,
} from '@agent-collaboration/switchboard-auth-ui/approval-workbench';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useCallback, useState, type ReactElement } from 'react';

import { mcpPersonQueryKey } from './approval-list-queries';
import type { PersonLinkStore } from './person-link-store';

export function usePortalArgumentsReader(
	store: PersonLinkStore,
	reportFailure?: () => Promise<boolean>,
): PortalArgumentsReader {
	return useMemo(
		() =>
			createPortalArgumentsReader(store, () => {
				void reportFailure?.();
			}),
		[store, reportFailure],
	);
}

/**
 * Reads a Portal approval's arguments once its card comes near the window. A long queue therefore
 * does not fill the ordered person link, where a decision waits for its turn too.
 */
export function createPortalArgumentsReader(
	store: PersonLinkStore,
	onChunkLoadError?: () => void,
): PortalArgumentsReader {
	return function LivePortalArguments({ children, requestId }): ReactElement {
		const [near, setNear] = useState(false);
		const watch = useCallback((node: HTMLDivElement | null) => {
			if (node === null) return undefined;
			if (typeof IntersectionObserver === 'undefined') {
				setNear(true);
				return undefined;
			}
			const observer = new IntersectionObserver(
				(entries) => {
					if (!entries.some((entry) => entry.isIntersecting)) return;
					setNear(true);
					observer.disconnect();
				},
				{ rootMargin: '400px' },
			);
			observer.observe(node);
			return (): void => observer.disconnect();
		}, []);
		const { data, isError, isFetching, refetch } = useQuery(
			{
				queryKey: mcpPersonQueryKey(store, {
					operation: 'readMcpToolArguments',
					approvalId: requestId,
				}),
				enabled: near,
				// Central never changes the arguments of a call.
				staleTime: Infinity,
				queryFn: async ({ signal }) => {
					const { readMcpToolArguments } = await import('./mcp-tool-arguments-reader').catch(
						(error: unknown): never => {
							onChunkLoadError?.();
							throw error;
						},
					);
					const read = await readMcpToolArguments({
						link: store.checked,
						approvalId: requestId,
						signal,
					});
					if (read.kind === 'error') throw new Error(read.reason);
					return read;
				},
			},
			store.queryClient,
		);
		const state: PortalArgumentsState =
			isError && !isFetching ? { kind: 'error' } : isError || !data ? { kind: 'loading' } : data;
		return (
			<div ref={watch} className="min-w-0">
				{children(state, (): void => {
					void refetch();
				})}
			</div>
		);
	};
}
