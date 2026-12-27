import { createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { approvalRequestRecordSchema } from './approval-schema';
import { M2ApprovalsInboxView } from './m2-approvals-inbox-view';
import type { SessionActionApprovalCardRecord } from './session-action-approval-schema';

const PHONE_VIEWPORT = { width: 390, height: 844 } as const;
const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;

const mountedRoots: Root[] = [];

function mountInBrowser(element: ReactElement): void {
	const container = document.createElement('div');
	// The inbox sits inside the page's side padding.
	container.style.padding = '0 16px';
	document.body.append(container);
	const root = createRoot(container);
	mountedRoots.push(root);
	flushSync(() => {
		root.render(element);
	});
}

beforeEach(async () => {
	await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
});

afterEach(async () => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
	await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
});

/** Mounts one approval, one question and one full-access request that all carry the same text. */
function mountRequestsCarrying(text: string): void {
	const shared = {
		expiresLabel: 'Expires in 5 min',
		status: 'waiting',
		workspaceId: 'ws-alpha',
		workspace: 'alpha',
		originKind: 'machine_session',
		machineId: 'mac-studio',
	};
	const fullAccess: SessionActionApprovalCardRecord = {
		kind: 'sessionAction',
		requestId: 'full-access',
		workspace: 'alpha',
		workspaceId: 'ws-alpha',
		machineLabel: 'Build Mac',
		status: 'waiting',
		expiresLabel: 'Expires in 5 min',
		decidedAt: null,
		consumedAt: null,
		subject: {
			kind: 'sessionFullAccess',
			target: {
				kind: 'createSession',
				endpointId: 'fixture',
				operationId: 'op-fixture',
				mode: 'fullAccess',
			},
			requestedBySessionId: null,
			note: text,
		},
	};
	mountInBrowser(
		createElement(M2ApprovalsInboxView, {
			organizationId: 'org-acme',
			organizationName: 'Acme',
			requests: [
				approvalRequestRecordSchema.parse({
					...shared,
					kind: 'providerApproval',
					requestId: 'approval',
					offer: {
						title: text,
						description: text,
						options: [
							{ id: 1, label: 'Allow once', effect: 'allow', lasts: { kind: 'thisRequest' } },
						],
					},
				}),
				approvalRequestRecordSchema.parse({
					...shared,
					kind: 'providerQuestion',
					requestId: 'question',
					offer: {
						prompt: text,
						fields: [
							{ kind: 'text', fieldId: 1, label: text, description: text, required: true },
							{ kind: 'boolean', fieldId: 2, label: text, description: text, required: true },
						],
					},
				}),
			],
			sessionActions: {
				requests: [fullAccess],
				busyRequestIds: new Set<string>(),
				onDecide: vi.fn(),
			},
			nextOperationId: (): string => 'op-1',
			onDecide: vi.fn(),
		}),
	);
}

/** The text a person sees in each marked place, in page order: line breaks and spaces included. */
function shownTexts(): Readonly<Record<string, readonly string[]>> {
	const shown: Record<string, string[]> = {};
	for (const element of document.querySelectorAll<HTMLElement>('[data-sb-literal-text]')) {
		(shown[element.dataset.sbLiteralText ?? ''] ??= []).push(element.innerText);
	}
	return shown;
}

describe('approval and question text in real Chromium', () => {
	it.each([
		['a bracketed label line', 'command: ls -la\n\n[x]: ./local-notes.txt'],
		['asterisks', 'command: ls build/*.tmp cache/* old/*'],
		['underscores', 'command: cat __init__.py _private_.txt'],
		['backslashes', 'command: grep \\*foo\\* a\\_b'],
		['repeated and leading spaces', "command: printf '%s'  a\n  indented   line\n\n\nlast line"],
		[
			'headings, lists, links, images, quotes, code and tags',
			'# One\n- [x] two\n> three\n[four](https://example.invalid/four)\n![five](https://example.invalid/five)\n`six` **seven** ~~eight~~\n<b>nine</b> &amp; ten',
		],
		['one long unbroken value', `command: ${'long'.repeat(200)}`],
	])('preserves %s in every place that shows request text', (_name, text) => {
		mountRequestsCarrying(text);

		expect(shownTexts()).toEqual({
			'approval-title': [text],
			'approval-description': [text],
			'question-prompt': [text],
			'question-field-label': [text, text],
			'question-field-description': [text, text],
			'full-access-note': [text],
		});
		expect(
			document.querySelector('[data-sb-literal-text] *, [data-slot="markdown-view"]'),
		).toBeNull();
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(PHONE_VIEWPORT.width);
	});

	it('names hidden characters in every place that shows request text', () => {
		mountRequestsCarrying('rm \u202etxt\u200b\u3164\u0085 命令');

		const shown = 'rm <U+202E>txt<U+200B><U+3164><U+0085> 命令';
		expect(shownTexts()).toEqual({
			'approval-title': [shown],
			'approval-description': [shown],
			'question-prompt': [shown],
			'question-field-label': [shown, shown],
			'question-field-description': [shown, shown],
			'full-access-note': [shown],
		});
	});

	it('shows a long description to its last line without an inner scroll area', () => {
		const text = Array.from({ length: 120 }, (_, index) => `line ${String(index + 1)}`).join('\n');

		mountRequestsCarrying(text);

		const places = document.querySelectorAll<HTMLElement>('[data-sb-literal-text]');
		expect(places).toHaveLength(8);
		for (const element of places) {
			expect(element.innerText).toBe(text);
			expect(element.scrollHeight).toBeLessThanOrEqual(element.clientHeight + 1);
		}
	});

	it('preserves the title and command in the confirmation of a lasting permission', async () => {
		const title = 'Run *two*  commands\n  in order';
		const command = 'ls build/*.tmp  cache/*\n\n  cat __init__.py';
		mountInBrowser(
			createElement(M2ApprovalsInboxView, {
				organizationId: 'org-acme',
				organizationName: 'Acme',
				requests: [
					approvalRequestRecordSchema.parse({
						kind: 'providerApproval',
						requestId: 'approval',
						expiresLabel: 'Expires in 5 min',
						status: 'waiting',
						workspaceId: 'ws-alpha',
						workspace: 'alpha',
						originKind: 'machine_session',
						machineId: 'mac-studio',
						offer: {
							title,
							subject: command,
							options: [
								{
									id: 1,
									label: 'Always allow',
									effect: 'allow',
									lasts: { kind: 'keptUntilChanged', kept: 'agentRulesFile' },
								},
							],
						},
					}),
				],
				nextOperationId: (): string => 'op-1',
				onDecide: vi.fn(),
			}),
		);

		await userEvent.click(page.getByRole('button', { name: 'Always allow' }));

		const dialog = page.getByRole('alertdialog');
		await expect.element(dialog).toBeVisible();
		const shown = [...dialog.element().querySelectorAll<HTMLElement>('p, dd')].map(
			(element) => element.innerText,
		);
		expect(shown).toContain(title);
		expect(shown).toContain(command);
	});
});
