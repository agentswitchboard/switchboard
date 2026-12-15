// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WorkspacesPanel } from './workspaces-panel';

afterEach(cleanup);

const workspace = { id: 'ws-lab', name: 'Lab', description: 'Research', status: 'active' };

describe('Active Workspaces pagination', () => {
	it('keeps loaded rows and a lower bound while the next page is pending, then shows the exact total', () => {
		const onLoadMore = vi.fn();
		const props = {
			workspaces: [workspace],
			audit: [],
			workspacesPagination: { hasMore: true, onLoadMore },
		};
		const { container, rerender } = render(createElement(WorkspacesPanel, props));
		expect(screen.getByText('Active Workspaces (1+)')).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Load more workspaces' }));
		expect(onLoadMore).toHaveBeenCalledOnce();

		rerender(
			createElement(WorkspacesPanel, {
				...props,
				workspacesPagination: { ...props.workspacesPagination, loadingMore: true },
			}),
		);
		expect(screen.getByText('Active Workspaces (1+)')).toBeTruthy();
		expect(screen.getByText('Lab')).toBeTruthy();
		const pending = screen.getByRole('button', { name: 'Loading more workspaces…' });
		expect(pending.hasAttribute('disabled')).toBe(true);
		fireEvent.click(pending);
		expect(onLoadMore).toHaveBeenCalledOnce();

		rerender(
			createElement(WorkspacesPanel, {
				...props,
				workspaces: [workspace, { ...workspace, id: 'ws-ops', name: 'Operations' }],
				workspacesPagination: { hasMore: false, onLoadMore },
			}),
		);
		expect(screen.getByText('Active Workspaces (2)')).toBeTruthy();
		expect(screen.getByText('Operations')).toBeTruthy();
		expect(container.querySelector('[data-load-more]')).toBeNull();
	});

	it('offers another page for an empty result only after initial loading finishes', () => {
		const props = {
			workspaces: [],
			audit: [],
			workspacesPagination: { hasMore: true, onLoadMore: vi.fn() },
		};
		const { container, rerender } = render(
			createElement(WorkspacesPanel, { ...props, loading: true }),
		);
		expect(screen.getByText('Active Workspaces (0)')).toBeTruthy();
		expect(screen.queryByText('No workspaces on this page.')).toBeNull();
		expect(container.querySelector('[data-load-more]')).toBeNull();

		rerender(createElement(WorkspacesPanel, props));
		expect(screen.getByText('Active Workspaces (0+)')).toBeTruthy();
		expect(screen.getByText('No workspaces on this page.')).toBeTruthy();
		expect(screen.queryByText('No active workspaces yet.')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Load more workspaces' }));
		expect(props.workspacesPagination.onLoadMore).toHaveBeenCalledOnce();
	});

	it.each(['omitted', 'exhausted'])(
		'keeps the original empty state with pagination %s',
		(state) => {
			const { container } = render(
				createElement(WorkspacesPanel, {
					workspaces: [],
					audit: [],
					...(state === 'omitted'
						? {}
						: { workspacesPagination: { hasMore: false, onLoadMore: vi.fn() } }),
				}),
			);
			const heading = screen.getByText('Active Workspaces (0)');
			const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
			const counts: string[] = [];
			for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
				if (node instanceof Text && /^\d+$/u.test(node.data.trim())) counts.push(node.data.trim());
			}
			expect(counts).toEqual(['0']);
			expect(screen.getByText('No active workspaces yet.')).toBeTruthy();
			expect(container.querySelector('[data-load-more]')).toBeNull();
			expect(screen.queryByRole('button', { name: /more workspaces/u })).toBeNull();
		},
	);
});
