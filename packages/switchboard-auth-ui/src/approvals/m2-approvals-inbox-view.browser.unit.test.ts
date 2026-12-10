import { createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import {
	approvalRequestRecordSchema,
	type ApprovalRequestRecord,
	type ApprovalRequestStatus,
} from './approval-schema';
import { M2ApprovalsInboxView, type ExternalApprovalCardRecord } from './m2-approvals-inbox-view';

const mountedRoots: Root[] = [];

function mountInBrowser(element: ReactElement): void {
	const container = document.createElement('div');
	document.body.append(container);
	const root = createRoot(container);
	mountedRoots.push(root);
	flushSync(() => {
		root.render(element);
	});
}

afterEach(() => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
});

/** An MCP tool-call approval drawn by its own card, which reports what the inbox told it. */
function mcpToolCall(
	requestId: string,
	status: ApprovalRequestStatus,
	workspace: string,
): ExternalApprovalCardRecord {
	return {
		requestId,
		originKind: 'mcp_tool_call',
		status,
		workspace,
		renderCard: ({ focused, isPhone }): ReactElement =>
			createElement(
				'article',
				{
					'data-external-card': requestId,
					'data-focused': String(focused),
					'data-phone': String(isPhone),
				},
				`MCP tool call ${requestId}`,
			),
	};
}

function shownCards(): readonly (string | null)[] {
	return [...document.querySelectorAll('[data-external-card]')].map((card) =>
		card.getAttribute('data-external-card'),
	);
}

function mountInbox(): void {
	mountInBrowser(
		createElement(M2ApprovalsInboxView, {
			organizationId: 'org-acme',
			organizationName: 'Acme',
			requests: [],
			externalRequests: [
				mcpToolCall('mcp-alpha-waiting', 'waiting', 'alpha'),
				mcpToolCall('mcp-beta-waiting', 'waiting', 'beta'),
				mcpToolCall('mcp-alpha-decided', 'decided', 'alpha'),
			],
			focusedRequestId: 'mcp-beta-waiting',
			nextOperationId: (): string => 'op-1',
			onDecide: vi.fn(),
		}),
	);
}

describe('M2ApprovalsInboxView with external requests in real Chromium', () => {
	it('counts external requests as waiting or decided and puts the focused one first', async () => {
		mountInbox();

		await expect.element(page.getByRole('tab', { name: 'Waiting (2)' })).toBeVisible();
		await expect.element(page.getByRole('tab', { name: 'Decided (1)' })).toBeVisible();
		await expect.element(page.getByRole('tab', { name: 'All (3)' })).toBeVisible();
		expect(shownCards()).toEqual(['mcp-beta-waiting', 'mcp-alpha-waiting']);
		expect(
			document
				.querySelector('[data-external-card="mcp-beta-waiting"]')
				?.getAttribute('data-focused'),
		).toBe('true');
		expect(
			document
				.querySelector('[data-external-card="mcp-alpha-waiting"]')
				?.getAttribute('data-focused'),
		).toBe('false');
	});

	it('filters external requests by status and by workspace', async () => {
		mountInbox();

		await userEvent.click(page.getByRole('tab', { name: 'Decided (1)' }));
		await expect.poll(shownCards).toEqual(['mcp-alpha-decided']);

		await userEvent.click(page.getByRole('tab', { name: 'All (3)' }));
		await expect
			.poll(shownCards)
			.toEqual(['mcp-beta-waiting', 'mcp-alpha-waiting', 'mcp-alpha-decided']);

		await userEvent.click(page.getByRole('button', { name: 'Filter by workspace' }));
		await userEvent.click(page.getByRole('button', { name: 'alpha (2)' }));

		await expect.poll(shownCards).toEqual(['mcp-alpha-waiting', 'mcp-alpha-decided']);
	});

	it('counts built-in and external requests together, puts a focused external card first and tells it the phone layout', async () => {
		// Arrange: one waiting built-in provider approval beside two external requests.
		const builtInApproval: ApprovalRequestRecord = approvalRequestRecordSchema.parse({
			kind: 'providerApproval',
			requestId: 'provider-alpha-waiting',
			expiresLabel: 'Expires in 5 min',
			status: 'waiting',
			offer: {
				title: 'Run the release checklist',
				options: [{ id: 1, label: 'Allow once', effect: 'allow', lasts: { kind: 'thisRequest' } }],
			},
			workspaceId: 'ws-alpha',
			workspace: 'alpha',
			originKind: 'machine_session',
			machineId: 'mac-studio',
		});

		// Act
		mountInBrowser(
			createElement(M2ApprovalsInboxView, {
				organizationId: 'org-acme',
				organizationName: 'Acme',
				requests: [builtInApproval],
				externalRequests: [
					mcpToolCall('mcp-beta-waiting', 'waiting', 'beta'),
					mcpToolCall('mcp-alpha-decided', 'decided', 'alpha'),
				],
				focusedRequestId: 'mcp-beta-waiting',
				isPhone: true,
				nextOperationId: (): string => 'op-1',
				onDecide: vi.fn(),
			}),
		);

		// Assert
		await expect.element(page.getByRole('tab', { name: 'Waiting (2)' })).toBeVisible();
		await expect.element(page.getByRole('tab', { name: 'Decided (1)' })).toBeVisible();
		await expect.element(page.getByRole('tab', { name: 'All (3)' })).toBeVisible();
		const builtInTitle = page.getByText('Run the release checklist').first();
		await expect.element(builtInTitle).toBeVisible();
		expect(shownCards()).toEqual(['mcp-beta-waiting']);
		const focusedExternal = document.querySelector('[data-external-card="mcp-beta-waiting"]');
		expect(focusedExternal?.getAttribute('data-focused')).toBe('true');
		expect(focusedExternal?.getAttribute('data-phone')).toBe('true');
		expect(
			(focusedExternal?.compareDocumentPosition(builtInTitle.element()) ?? 0) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
	});
});
