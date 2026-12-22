import { createElement, useState, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { MarkdownComposer, prefetchMarkdownComposer } from './markdown-composer';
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
		expect(
			container.querySelectorAll('[data-slot="markdown-composer-loading"] [data-slot="skeleton"]')
				.length,
		).toBeGreaterThan(1);

		const editor = page.getByRole('textbox', { name: 'Message body' });
		await expect.element(editor, { timeout: 5_000 }).toBeVisible();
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

	it('mounts a prefetched editor and focuses it in the opening commit', async () => {
		await prefetchMarkdownComposer();
		const { container } = mountInBrowser(
			createElement(MarkdownComposer, { value: '**ready**', autoFocus: true, onChange: vi.fn() }),
		);
		expect(container.querySelector('[data-slot="markdown-composer-loading"]')).toBeNull();
		const editor = container.querySelector('[role="textbox"]');
		expect(editor?.querySelector('strong')?.textContent).toBe('ready');
		expect(document.activeElement).toBe(editor);
	});

	it.each([
		['Bold', 'strong', '**draft**'],
		['Italic', 'em', '*draft*'],
		['Strikethrough', 's', '~~draft~~'],
		['Inline code', 'code', '`draft`'],
		['Code block', 'pre code', '```\ndraft\n```'],
		['Heading', 'h2', '## draft'],
		['Bullet list', 'ul li', '- draft'],
		['Ordered list', 'ol li', '1. draft'],
		['Blockquote', 'blockquote', '> draft'],
	])(
		'applies %s to the selected text and serializes its Markdown',
		async (label, selector, markdown) => {
			const onValue = vi.fn<(value: string) => void>();
			const onSubmit = vi.fn<(value: string) => void>();
			const { container } = mountInBrowser(
				createElement(ControlledComposer, { initialValue: 'draft', onValue, onSubmit }),
			);
			const editor = page.getByRole('textbox', { name: 'Message body' });
			await userEvent.click(editor);
			await userEvent.keyboard(
				'{End}{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}',
			);
			expect(window.getSelection()?.toString()).toBe('draft');
			const button = page.getByRole('button', { name: label, exact: true });
			await expect.element(button).toHaveAttribute('aria-pressed', 'false');
			await userEvent.click(button);
			await expect.element(button).toHaveAttribute('aria-pressed', 'true');
			expect(container.querySelector(`[role="textbox"] ${selector}`)?.textContent).toBe('draft');
			expect(document.activeElement).toBe(editor.element());
			expect(onValue).toHaveBeenLastCalledWith(markdown);
			await userEvent.keyboard('{Control>}{Enter}{/Control}');
			expect(onSubmit).toHaveBeenCalledExactlyOnceWith(markdown);
		},
	);

	it.each([
		[360, 800],
		[393, 844],
	])('preserves Markdown typography and wraps the toolbar at %i × %i', async (width, height) => {
		await page.viewport(width, height);
		try {
			const { container } = mountInBrowser(
				createElement(MarkdownComposer, {
					value:
						'## Heading\n\nParagraph with `code`\n\n> Quoted\n\n```\n' +
						'long'.repeat(200) +
						'\n```',
					onChange: vi.fn(),
				}),
			);
			const editor = page.getByRole('textbox', { name: 'Message' });
			await expect.element(editor).toBeVisible();
			const heading = container.querySelector('h2');
			const body = container.querySelector('p');
			const quote = container.querySelector('blockquote');
			const inlineCode = container.querySelector('code:not(pre code)');
			if (!heading || !body || !quote || !inlineCode) throw new Error('Missing Markdown structure');
			expect(Number.parseFloat(getComputedStyle(heading).fontWeight)).toBeGreaterThanOrEqual(600);
			expect(Number.parseFloat(getComputedStyle(heading).fontSize)).toBeGreaterThan(
				Number.parseFloat(getComputedStyle(body).fontSize),
			);
			expect(Number.parseFloat(getComputedStyle(quote).borderLeftWidth)).toBeGreaterThan(0);
			const tokens = document.createElement('span');
			tokens.className = 'font-mono text-primary-text bg-control-active';
			container.append(tokens);
			const expected = getComputedStyle(tokens);
			const codeStyle = getComputedStyle(inlineCode);
			expect(codeStyle.fontFamily).toMatch(/monospace/iu);
			expect(codeStyle.fontFamily).toBe(expected.fontFamily);
			expect(codeStyle.color).toBe(expected.color);
			expect(codeStyle.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');

			await userEvent.click(page.elementLocator(heading));
			const headingButton = page.getByRole('button', { name: 'Heading', exact: true });
			await expect.element(headingButton).toHaveAttribute('aria-pressed', 'true');
			expect(expected.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
			await expect
				.poll(() => getComputedStyle(headingButton.element()).backgroundColor)
				.toBe(expected.backgroundColor);
			expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
			const buttons = container.querySelectorAll('[role="toolbar"] button');
			expect(buttons).toHaveLength(9);
			for (const button of buttons)
				expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(width);
		} finally {
			await page.viewport(1280, 800);
		}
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
		expect(document.querySelectorAll('[role="toolbar"] button:disabled')).toHaveLength(9);
		await userEvent.click(editor, { force: true });
		await userEvent.keyboard('more{Meta>}{Enter}{/Meta}');

		await expect.element(editor).toHaveTextContent('Locked text');
		expect(onChange).not.toHaveBeenCalled();
		expect(onSubmit).not.toHaveBeenCalled();
	});
});

describe('MarkdownView in a real browser', () => {
	it.each([
		[360, 800],
		[393, 844],
	])(
		'previews approval links inside a %i × %i viewport and keeps Board links direct',
		async (width, height) => {
			await page.viewport(width, height);
			try {
				const styleTagsBefore = document.querySelectorAll('style').length;
				const href = 'https://example.invalid/runbook?step=' + 'long'.repeat(90);
				const markdown = [
					'# Review this',
					'## Details',
					'### Summary',
					'#### Checklist',
					'##### Notes',
					'###### Extra',
					'[Release runbook](' + href + ')',
					'[Audit notes][r]',
					'[r]: https://evil.example/phish',
					'<https://example.invalid/checklist>',
					'[](https://example.invalid/empty)',
					'![Remote image](https://example.invalid/pixel)',
					'[Unsafe](javascript:alert(1))',
					'- [x] Done',
					'<script>alert(1)</script>',
				].join('\n\n');
				const { container, rerender } = mountInBrowser(
					createElement(MarkdownView, { markdown, profile: 'approval' }),
				);
				expect(
					container.querySelector(
						'a, h1, h2, h3, h4, h5, h6, img, script, input, .task-list-item svg',
					),
				).toBeNull();
				expect(container.querySelector('p')?.textContent).toBe('Review this');
				expect(container.querySelector('[data-slot="approval-task-marker"]')?.textContent).toBe(
					'[x]',
				);
				expect(container.textContent).not.toContain(href);
				expect(container.textContent).not.toContain('https://evil.example/phish');
				expect(
					container.textContent?.match(/https:\/\/example\.invalid\/checklist/gu),
				).toHaveLength(1);
				expect(container.textContent).toContain('Remote image');
				expect(container.textContent).toContain('<script>alert(1)</script>');
				expect(container.querySelectorAll('[data-slot="approval-link-trigger"]')).toHaveLength(4);
				const trigger = page.getByRole('button', { name: 'Release runbook' });
				await userEvent.click(trigger);
				const popup = page.getByRole('dialog', { name: 'Release runbook' });
				await expect.element(popup).toBeVisible();
				await expect.element(popup).toHaveAttribute('data-slot', 'approval-link-popover');
				expect(popup.element().getAttribute('aria-modal')).not.toBe('true');
				expect(trigger.element().closest('[inert]')).toBeNull();
				expect(popup.element().querySelector('[data-slot="approval-link-host"]')?.textContent).toBe(
					'example.invalid',
				);
				expect(popup.element().querySelector('[data-slot="approval-link-url"]')?.textContent).toBe(
					href,
				);
				const open = popup.getByRole('link', { name: 'Open link' });
				await expect.element(open).toHaveAttribute('data-slot', 'approval-link-open');
				await expect.element(open).toHaveAttribute('href', href);
				await expect.element(open).toHaveAttribute('target', '_blank');
				await expect.element(open).toHaveAttribute('rel', 'noopener noreferrer');
				await expect.element(popup.getByRole('button', { name: 'Copy' })).toBeEnabled();
				await expect
					.poll(() => {
						const rect = popup.element().getBoundingClientRect();
						return rect.width > 0 && rect.left >= 0 && rect.right <= width;
					})
					.toBe(true);
				expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
				expect(document.querySelectorAll('style').length).toBe(styleTagsBefore);
				await userEvent.keyboard('{Escape}');
				await expect.element(popup).not.toBeInTheDocument();
				await expect.element(trigger).toHaveAttribute('aria-expanded', 'false');
				await userEvent.click(page.getByRole('button', { name: 'External link', exact: true }));
				await expect.element(page.getByRole('dialog', { name: 'External link' })).toBeVisible();
				expect(document.querySelector('[data-slot="approval-link-url"]')?.textContent).toBe(
					'https://example.invalid/empty',
				);
				await userEvent.keyboard('{Escape}');
				await expect.element(page.getByRole('dialog')).not.toBeInTheDocument();
				rerender(
					createElement(MarkdownView, {
						markdown: '# Review this\n\n[Runbook](https://example.invalid/runbook)\n\n- [x] Done',
						profile: 'full',
					}),
				);
				await expect
					.element(page.getByRole('heading', { level: 1 }))
					.toHaveTextContent('Review this');
				const link = page.getByRole('link', { name: 'Runbook' });
				await expect.element(link).toHaveAttribute('href', 'https://example.invalid/runbook');
				await expect.element(link).toHaveAttribute('target', '_blank');
				await expect.element(link).toHaveAttribute('rel', 'noopener noreferrer');
				expect(
					container.querySelector('.task-list-item .lucide-check.text-positive'),
				).not.toBeNull();
				expect(container.querySelector('[data-slot="approval-link-trigger"]')).toBeNull();
			} finally {
				await page.viewport(1280, 800);
			}
		},
	);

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
