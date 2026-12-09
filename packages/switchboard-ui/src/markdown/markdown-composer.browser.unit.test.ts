import { createElement, useState, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { MarkdownComposer } from './markdown-composer';
import { MarkdownView } from './markdown-view';

interface MountedComponent {
	readonly container: HTMLElement;
	readonly rerender: (next: ReactElement) => void;
}

const mountedRoots: Root[] = [];

/** Mounts outside React's act() environment so real browser events drive every update. */
function mountInBrowser(element: ReactElement): MountedComponent {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	mountedRoots.push(root);
	flushSync(() => {
		root.render(element);
	});
	return {
		container,
		rerender: (next): void => {
			flushSync(() => {
				root.render(next);
			});
		},
	};
}

afterEach(() => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
});

function tipTapModulesRequested(): boolean {
	return performance
		.getEntriesByType('resource')
		.some((entry) => entry.name.toLowerCase().includes('tiptap'));
}

/** A parent that owns the composer's Markdown value, as every real caller does. */
function ControlledComposer(props: {
	readonly initialValue: string;
	readonly onSubmit: (markdown: string) => void;
	readonly onValue: (markdown: string) => void;
}): ReactElement {
	const [value, setValue] = useState(props.initialValue);
	return createElement(MarkdownComposer, {
		value,
		ariaLabel: 'Message body',
		placeholder: 'Write something…',
		onChange: (markdown: string): void => {
			setValue(markdown);
			props.onValue(markdown);
		},
		onSubmit: props.onSubmit,
	});
}

// Runs first in this file: nothing has mounted a composer yet, so no TipTap module has loaded.
describe('MarkdownComposer in a real browser', () => {
	it('loads TipTap only when it mounts, types Markdown and submits a Markdown string on ⌘/Ctrl+Enter', async () => {
		expect(tipTapModulesRequested()).toBe(false);
		const styleTagsBefore = document.querySelectorAll('style').length;
		const onSubmit = vi.fn<(markdown: string) => void>();
		const onValue = vi.fn<(markdown: string) => void>();

		const { container } = mountInBrowser(
			createElement(ControlledComposer, { initialValue: '', onSubmit, onValue }),
		);
		expect(container.querySelector('[data-slot="markdown-composer-loading"]')).not.toBeNull();

		const editor = page.getByRole('textbox', { name: 'Message body' });
		await expect.element(editor).toBeVisible();
		expect(tipTapModulesRequested()).toBe(true);
		expect(
			editor.element().querySelector('[data-placeholder]')?.getAttribute('data-placeholder'),
		).toBe('Write something…');

		await userEvent.click(editor);
		await userEvent.keyboard('Hello **world**{Enter}- first{Enter}second');
		expect(onSubmit).not.toHaveBeenCalled();
		await expect.poll(() => editor.getByRole('listitem').elements().length).toBe(2);

		await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
		await userEvent.keyboard('{Control>}{Enter}{/Control}');

		const expectedMarkdown = 'Hello **world**\n\n- first\n- second';
		expect(onSubmit.mock.calls).toEqual([[expectedMarkdown], [expectedMarkdown]]);
		expect(onValue).toHaveBeenLastCalledWith(expectedMarkdown);
		// TipTap runs without injectCSS: the page CSP (style-src 'self') refuses runtime <style> tags.
		expect(document.querySelectorAll('style').length).toBe(styleTagsBefore);
	});

	it('loads a restored value, clears on an external reset without echoing it, and never submits empty text', async () => {
		const onChange = vi.fn<(markdown: string) => void>();
		const onSubmit = vi.fn<(markdown: string) => void>();
		const render = (value: string): ReactElement =>
			createElement(MarkdownComposer, { value, ariaLabel: 'Draft body', onChange, onSubmit });
		const { rerender } = mountInBrowser(render('Restored **draft** with `code`'));
		const editor = page.getByRole('textbox', { name: 'Draft body' });

		await expect.element(editor).toHaveTextContent('Restored draft with code');
		await expect.element(editor.getByText('draft', { exact: true })).toBeVisible();
		expect(editor.element().querySelector('strong')?.textContent).toBe('draft');
		expect(editor.element().querySelector('code')?.textContent).toBe('code');

		rerender(render(''));

		await expect.element(editor).toHaveTextContent('');
		expect(onChange).not.toHaveBeenCalled();
		await userEvent.click(editor);
		await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
		expect(onSubmit).not.toHaveBeenCalled();
	});

	it('refuses typing and submission while disabled', async () => {
		const onChange = vi.fn<(markdown: string) => void>();
		const onSubmit = vi.fn<(markdown: string) => void>();
		mountInBrowser(
			createElement(MarkdownComposer, {
				value: 'Locked text',
				ariaLabel: 'Locked body',
				disabled: true,
				onChange,
				onSubmit,
			}),
		);
		const editor = page.getByRole('textbox', { name: 'Locked body' });

		await expect.element(editor).toHaveAttribute('contenteditable', 'false');
		await userEvent.click(editor, { force: true });
		await userEvent.keyboard('more{Meta>}{Enter}{/Meta}');

		await expect.element(editor).toHaveTextContent('Locked text');
		expect(onChange).not.toHaveBeenCalled();
		expect(onSubmit).not.toHaveBeenCalled();
	});
});

describe('MarkdownView in a real browser', () => {
	it('renders GFM structure and leaves raw HTML inert', async () => {
		const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
		const markdown = [
			'# Release notes',
			'',
			'Ship **bold** and *calm* changes with `pnpm build`.',
			'',
			'```ts',
			'const answer = 42;',
			'```',
			'',
			'- first',
			'- second',
			'',
			'- [x] tests pass',
			'- [ ] docs updated',
			'',
			'| Lane | Result |',
			'| --- | --- |',
			'| unit | pass |',
			'',
			'> quoted',
			'',
			'[Switchboard](https://example.test/docs) and [bad](javascript:alert(2))',
			'',
			'<script>alert(1)</script>',
			'<img src="x" onerror="alert(3)">',
		].join('\n');

		const { container } = mountInBrowser(createElement(MarkdownView, { markdown }));
		const view = page.elementLocator(container);

		await expect
			.element(view.getByRole('heading', { level: 1 }))
			.toHaveTextContent('Release notes');
		expect(container.querySelector('strong')?.textContent).toBe('bold');
		expect(container.querySelector('em')?.textContent).toBe('calm');
		expect(container.querySelector('p > code')?.textContent).toBe('pnpm build');
		expect(container.querySelector('pre > code.language-ts')?.textContent).toBe(
			'const answer = 42;\n',
		);
		expect(container.querySelectorAll('ul > li')).toHaveLength(4);
		expect(
			[...container.querySelectorAll<HTMLInputElement>('li input[type="checkbox"]')].map(
				(box) => box.checked,
			),
		).toEqual([true, false]);
		expect([...container.querySelectorAll('thead th')].map((cell) => cell.textContent)).toEqual([
			'Lane',
			'Result',
		]);
		expect([...container.querySelectorAll('tbody td')].map((cell) => cell.textContent)).toEqual([
			'unit',
			'pass',
		]);
		// Raw HTML stays literal text: visible to the reader, never parsed into elements.
		expect(container.textContent).toContain('<script>alert(1)</script>');
		expect(container.querySelector('blockquote')?.textContent?.trim()).toBe('quoted');

		const link = view.getByRole('link', { name: 'Switchboard' });
		await expect.element(link).toHaveAttribute('href', 'https://example.test/docs');
		await expect.element(link).toHaveAttribute('rel', 'noopener noreferrer');
		await expect.element(link).toHaveAttribute('target', '_blank');
		expect(
			view.getByRole('link', { name: 'bad' }).element().getAttribute('href') ?? '',
		).not.toMatch(/^javascript:/iu);

		expect(container.querySelectorAll('script')).toHaveLength(0);
		expect(container.querySelectorAll('img')).toHaveLength(0);
		expect(alertSpy).not.toHaveBeenCalled();
		alertSpy.mockRestore();
	});

	it('scrolls a wide table inside its own box at a phone width', async () => {
		await page.viewport(390, 844);
		const header = `| ${Array.from({ length: 12 }, (_unused, index) => `column-${String(index)}`).join(' | ')} |`;
		const divider = `| ${Array.from({ length: 12 }, () => '---').join(' | ')} |`;
		const row = `| ${Array.from({ length: 12 }, () => 'value').join(' | ')} |`;
		const { container } = mountInBrowser(
			createElement(MarkdownView, { markdown: [header, divider, row].join('\n') }),
		);
		const scroller = container.querySelector('[data-slot="markdown-table-scroll"]');

		expect(scroller).not.toBeNull();
		expect(scroller?.scrollWidth ?? 0).toBeGreaterThan(scroller?.clientWidth ?? 0);
		expect(document.documentElement.scrollWidth - window.innerWidth).toBeLessThanOrEqual(0);
		await page.viewport(1280, 800);
	});
});
