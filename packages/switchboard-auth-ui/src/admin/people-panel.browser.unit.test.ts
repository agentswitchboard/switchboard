import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { PeoplePanel } from './people-panel';

it('keeps phone actions compact and routes Enter in the dialog to Cancel', async () => {
	await page.viewport(360, 800);
	const container = document.body.appendChild(document.createElement('div'));
	const root = createRoot(container);
	const onConfirmRemoveMember = vi.fn();
	try {
		flushSync(() =>
			root.render(
				createElement(PeoplePanel, {
					members: [
						{
							id: 'one',
							name: 'Robin',
							email: 'r@example.invalid',
							roleLabel: 'Member',
							removable: true,
						},
					],
					organizationName: 'Research',
					onConfirmRemoveMember,
				}),
			),
		);
		const button = page.getByRole('button', { name: 'Remove r@example.invalid' }).element();
		if (!(button instanceof HTMLButtonElement)) throw new Error('Missing Remove');
		const heading = page.getByRole('heading', { name: 'People' }).element();
		expect(heading.getBoundingClientRect().width).toBeLessThanOrEqual(1);
		const before = button.getBoundingClientRect();
		button.focus();
		flushSync(() => button.click());
		flushSync(() => button.click());
		expect(button.dataset.sbConfirmPhase).toBe('arming');
		expect(button.getAttribute('aria-label')).toBe('Remove r@example.invalid');
		expect(button.querySelector('svg.lucide-triangle-alert')).not.toBeNull();
		expect(button.textContent).toBe('');
		await expect.poll(() => button.dataset.sbConfirmPhase).toBe('armed');
		expect(button.getAttribute('aria-label')).toBe('Confirm remove');
		const after = button.getBoundingClientRect();
		expect([after.left, after.width, after.height]).toEqual([
			before.left,
			before.width,
			before.height,
		]);
		await userEvent.keyboard('{Enter}');
		const dialog = page.getByRole('alertdialog');
		await expect.element(dialog.getByRole('button', { name: 'Cancel' })).toHaveFocus();
		await userEvent.keyboard('{Enter}');
		await expect.element(dialog).not.toBeInTheDocument();
		expect(onConfirmRemoveMember).not.toHaveBeenCalled();
	} finally {
		root.unmount();
		container.remove();
	}
});
