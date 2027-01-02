import type { Locator, Page } from 'playwright';
import { expect } from 'vitest';
import { z } from 'zod';

import {
	abandonedPortalId,
	approvedPortalId,
	longPortalArguments,
	overduePortalId,
	personalPortalId,
	sharedPortalId,
} from './portal-approval-scenarios';
import type {
	StandInCallResult,
	StandInCentralApprovals,
	StandInCentralCall,
} from './stand-in-central-approvals';

const portalBodySchema = z.looseObject({
	operation: z.string(),
	filter: z.string().optional(),
	approvalId: z.string().optional(),
	operationId: z.string().optional(),
	fromByte: z.number().optional(),
	decision: z.string().optional(),
});

function portalBodies(
	central: Pick<StandInCentralApprovals, 'calls'>,
	operation: string,
): readonly z.infer<typeof portalBodySchema>[] {
	return central.calls
		.filter(({ call }) => call === 'mcpPerson')
		.map(({ body }) => portalBodySchema.parse(body))
		.filter((body) => body.operation === operation);
}

/**
 * Central's faults for the scenario: the shared approval's second part is refused, and the first
 * decision on the personal one is lost before Central sees it.
 */
export function portalFaults(): (request: {
	readonly call: string;
	readonly body: unknown;
	readonly dropConnection: () => void;
}) => StandInCallResult {
	let lostDecision = false;
	return ({ body, call, dropConnection }) => {
		if (call !== 'mcpPerson') return { kind: 'fallthrough' };
		const { approvalId, fromByte = 0, operation } = portalBodySchema.parse(body);
		if (operation === 'readMcpToolArguments' && approvalId === sharedPortalId && fromByte > 0)
			return { kind: 'handled', body: { result: 'refused', reason: { kind: 'notFound' } } };
		if (operation === 'decideMcpToolApproval' && approvalId === personalPortalId && !lostDecision) {
			lostDecision = true;
			dropConnection();
			return { kind: 'dropped' };
		}
		return { kind: 'fallthrough' };
	};
}

async function expectWidth(page: Page): Promise<void> {
	expect(
		await page.evaluate('document.documentElement.scrollWidth - window.innerWidth'),
	).toBeLessThanOrEqual(0);
}

/** The page's own journey: the badge, the queue, whole arguments, and every way a decision can go. */
export async function checkPortalApprovals(props: {
	readonly page: Page;
	readonly issuer: string;
	readonly central: StandInCentralApprovals;
	readonly chooseStatus: (label: 'All') => Promise<void>;
}): Promise<void> {
	const { central, issuer, page } = props;
	const cardOf = (approvalId: string): Locator =>
		page.locator(`[data-sb-approval-card="${approvalId}"]`);
	const settledAs = (approvalId: string, status: string): Promise<void> =>
		page
			.locator(`[data-sb-approval-card="${approvalId}"][data-sb-approval-status="${status}"]`)
			.waitFor();
	const press = (approvalId: string, name: string): Locator =>
		cardOf(approvalId).getByRole('button', { name, exact: true });
	const filters = (): readonly (string | undefined)[] =>
		portalBodies(central, 'listMcpToolApprovals').map(({ filter }) => filter);

	// Another page: its badge counts what waits, and asks for nothing more.
	await page.goto(`${issuer}/me`);
	await page
		.locator('[data-sb-top-bar="desktop"] [data-sb-topbar-chip]')
		.filter({ hasText: '3' })
		.first()
		.waitFor();
	expect(filters()).toEqual(['waiting']);
	expect(portalBodies(central, 'readMcpToolArguments')).toEqual([]);

	await page.goto(`${issuer}/approvals`);
	await page.getByRole('button', { name: 'Status: Waiting 3', exact: true }).waitFor();
	expect(await page.locator('[data-approval-type]').allTextContents()).toEqual([
		'All 3',
		'Portal 3',
		'Agent 0',
		'Sessions 0',
		'Machines 0',
	]);
	const row = page.locator(`[data-approval-row="${personalPortalId}"]`);
	expect(await row.locator('[data-sb-portal-flow]').getAttribute('title')).toBe(
		'Workspace bot → gmail_personal / send_draft',
	);
	expect(await row.innerText()).toContain('Only you');

	// Three parts, asked for by Central's own byte positions, make the exact text.
	const personal = cardOf(personalPortalId);
	await row.click();
	await expect.poll(() => press(personalPortalId, 'Approve once').isEnabled()).toBe(true);
	const positions = portalBodies(central, 'readMcpToolArguments')
		.filter(({ approvalId }) => approvalId === personalPortalId)
		.map(({ fromByte }) => fromByte);
	expect(positions).toHaveLength(3);
	expect(positions[0]).toBe(0);
	expect(positions[1]).toBeGreaterThan(130_000);
	const summary = await personal.locator('[data-sb-portal-arguments-summary]').innerText();
	expect(summary).toContain('id: 9007199254740993');
	expect(summary).toContain('+3 more');
	await press(personalPortalId, 'Show JSON').click();
	const json = await personal.locator('[data-sb-portal-arguments-json]').textContent();
	expect(json === longPortalArguments.replace('\u202e', '<U+202E>')).toBe(true);
	for (const viewport of [
		{ width: 390, height: 844 },
		{ width: 1280, height: 840 },
	]) {
		await page.setViewportSize(viewport);
		await expectWidth(page);
	}

	// Half of the other text arrived. None of it shows, and only Decline is open.
	await page.locator(`[data-approval-row="${sharedPortalId}"]`).click();
	await cardOf(sharedPortalId).getByText('Full arguments could not be loaded.').waitFor();
	expect(await cardOf(sharedPortalId).innerText()).not.toContain('xxxx');
	expect(await press(sharedPortalId, 'Approve once').isDisabled()).toBe(true);
	await press(sharedPortalId, 'Decline').click();
	await settledAs(sharedPortalId, 'declined');
	expect(central.portalApproval(sharedPortalId)?.state).toBe('declined');

	// The connection drops with the first decision. The second press repeats that decision.
	await press(personalPortalId, 'Approve once').click();
	const status = page.locator('[data-sb-live-approvals-status]');
	await status.getByText('Your portal decision is safe to send again.').waitFor();
	expect(central.portalApproval(personalPortalId)?.state).toBe('pending');
	await press(personalPortalId, 'Approve once').click();
	await settledAs(personalPortalId, 'approved');
	const decisions = portalBodies(central, 'decideMcpToolApproval').filter(
		({ approvalId }) => approvalId === personalPortalId,
	);
	expect(decisions.map(({ decision }) => decision)).toEqual(['approve', 'approve']);
	expect(decisions[1]?.operationId).toBe(decisions[0]?.operationId);
	expect(central.portalApproval(personalPortalId)?.state).toBe('approved');

	// The caller gave up in the meantime.
	central.withdrawPortalApproval(abandonedPortalId);
	await press(abandonedPortalId, 'Approve once').click();
	await status.getByText('This portal approval has already ended.').waitFor();
	await settledAs(abandonedPortalId, 'withdrawn');
	expect(await press(abandonedPortalId, 'Approve once').count()).toBe(0);
	await page.getByRole('button', { name: 'Status: Waiting 0', exact: true }).waitFor();

	// Only now does the page ask for the history, with what Central still calls pending.
	expect(new Set(filters())).toEqual(new Set(['waiting']));
	await props.chooseStatus('All');
	await settledAs(overduePortalId, 'expired');
	expect(filters().at(-1)).toBe('all');
	await page.locator(`[data-approval-row="${overduePortalId}"]`).click();
	await expect.poll(() => cardOf(overduePortalId).innerText()).toContain('late: true');
	expect(await cardOf(overduePortalId).innerText()).toContain('Expired');
	expect(await press(overduePortalId, 'Approve once').count()).toBe(0);
	await settledAs(approvedPortalId, 'approved');
	await page.locator(`[data-approval-row="${approvedPortalId}"]`).click();
	await cardOf(approvedPortalId)
		.getByText('Arguments expired and are no longer available.')
		.waitFor();
}

/** `/approvals/<id>` of a Portal approval, which no other approval kind knows. */
export async function checkPortalDeeplink(props: {
	readonly page: Page;
	readonly issuer: string;
	readonly central: StandInCentralApprovals;
}): Promise<void> {
	const { central, issuer, page } = props;
	const before = central.calls.length;
	await page.goto(`${issuer}/approvals/${personalPortalId}`);
	await page.locator('[data-sb-focused-approval="live"]').waitFor();
	const card = page.locator(`[data-sb-approval-card="${personalPortalId}"]`);
	await card.waitFor();
	expect(
		await page
			.locator('[data-approvals-card-item]')
			.first()
			.getAttribute('data-approvals-card-item'),
	).toBe(personalPortalId);
	const asked = central.calls.slice(before);
	const readsThis = ({ body, call }: StandInCentralCall): boolean =>
		call === 'mcpPerson' && portalBodySchema.parse(body).operation === 'readMcpToolApproval';
	expect(asked.filter(readsThis)).toHaveLength(1);
	await page.setViewportSize({ width: 390, height: 844 });
	await expectWidth(page);
	await expect
		.poll(() => card.getByRole('button', { name: 'Approve once' }).isEnabled())
		.toBe(true);
}
