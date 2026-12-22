// @vitest-environment jsdom
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { it, expect, vi } from 'vitest';

import { TopbarRefreshButton } from './topbar-refresh-button';

it.each([true, false])(
	'separates refresh progress from disabled actions (icon only %s)',
	(iconOnly) => {
		const host = document.createElement('div');
		const root = createRoot(host);
		const onRefresh = vi.fn();
		try {
			for (const [refreshing, disabled] of [
				[false, false],
				[true, false],
				[false, true],
			] as const) {
				flushSync(() =>
					root.render(
						createElement(TopbarRefreshButton, { iconOnly, refreshing, disabled, onRefresh }),
					),
				);
				const button = host.querySelector('button');
				if (!button) throw new Error('Missing refresh button');
				expect(button.textContent).toBe('Refresh');
				expect(button.disabled).toBe(refreshing || disabled);
				expect(button.getAttribute('aria-busy')).toBe(refreshing ? 'true' : null);
				expect(button.querySelector('svg')?.classList.contains('animate-spin')).toBe(refreshing);
				expect(button.querySelector('svg')?.classList.contains('motion-reduce:animate-none')).toBe(
					refreshing,
				);
				expect(Boolean(button.querySelector('span.sr-only'))).toBe(iconOnly);
				button.click();
			}
			expect(onRefresh).toHaveBeenCalledOnce();
		} finally {
			root.unmount();
		}
	},
);
