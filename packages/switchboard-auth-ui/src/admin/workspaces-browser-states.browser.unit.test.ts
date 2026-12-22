import { SwitchboardShell } from '@agent-collaboration/switchboard-ui/shell';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import {
	WorkspaceJoinRequestsSection,
	type WorkspaceJoinRequestsSectionProps,
} from './workspace-join-requests-section';
import type {
	WorkspaceJoinRequestRow,
	WorkspaceMembershipStatus,
} from './workspace-membership-schema';
import type { WorkspacesMachinesSummaryView } from './workspaces-machines-summary';
import {
	WorkspacesPanel,
	type WorkspaceListItem,
	type WorkspacesPanelProps,
} from './workspaces-panel';

const PHONE_VIEWPORT = { width: 390, height: 844 } as const;
const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;
const LAYOUT_VIEWPORTS = [
	{ label: 'phone', viewport: PHONE_VIEWPORT },
	{ label: 'desktop', viewport: DESKTOP_VIEWPORT },
] as const;
const ENROLLMENT_ID = '019a3dce-2000-7000-8000-0000000000e1';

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

/** The signed-in page frame the workspaces route renders inside, in its responsive (live) mode. */
function inShell(children: ReactNode): ReactElement {
	return createElement(
		SwitchboardShell,
		{
			organizationName: 'Example Org',
			activeRoute: 'workspaces',
			account: { name: 'Ada Example', email: 'ada@example.test', roleLabel: 'Owner' },
			onSelectRoute: vi.fn(),
			onSignOut: vi.fn(),
		},
		children,
	);
}

afterEach(async () => {
	for (const root of mountedRoots.splice(0)) root.unmount();
	document.body.replaceChildren();
	window.scrollTo({ top: 0 });
	await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
});

function readHorizontalPageOverflow(): number {
	return document.documentElement.scrollWidth - window.innerWidth;
}

function rectanglesOverlap(first: DOMRect, second: DOMRect): boolean {
	return (
		first.left < second.right &&
		second.left < first.right &&
		first.top < second.bottom &&
		second.top < first.bottom
	);
}

function requireElement(element: Element | null, description: string): HTMLElement {
	if (!(element instanceof HTMLElement)) {
		throw new Error(`Expected ${description} to be rendered`);
	}
	return element;
}

const LONG_WORKSPACE_NAME = `workspace-${'platform-infrastructure-'.repeat(6)}east`;
const LONG_DESCRIPTION = `Hosts ${'the shared build cache, deploy keys and release automation for every team; '.repeat(4)}`;

function buildWorkspaces(): readonly WorkspaceListItem[] {
	return [
		{
			id: '019a3dce-2000-7000-8000-0000000000a1',
			name: LONG_WORKSPACE_NAME,
			description: LONG_DESCRIPTION,
			status: 'active',
		},
		{
			id: '019a3dce-2000-7000-8000-0000000000a2',
			name: 'staging',
			description: 'Staging verification',
			status: 'active',
		},
		{
			id: '019a3dce-2000-7000-8000-0000000000a3',
			name: 'review-lab',
			description: 'Review sandboxes',
			status: 'active',
		},
	];
}

/** The viewer manages the first workspace and, as Org Owner, may join the others. */
function buildManagerOfFirstWorkspace(
	workspaces: readonly WorkspaceListItem[],
): Readonly<Record<string, WorkspaceMembershipStatus>> {
	const membershipStatus: Record<string, WorkspaceMembershipStatus> = {};
	for (const [index, workspace] of workspaces.entries()) {
		membershipStatus[workspace.id] =
			index === 0
				? { kind: 'joined', role: 'workspace_manager' }
				: { kind: 'notJoined', canJoinAsOwner: true, archived: false };
	}
	return membershipStatus;
}

function buildPanelProps(overrides: Partial<WorkspacesPanelProps> = {}): WorkspacesPanelProps {
	return {
		organizationName: 'Example Org',
		workspaces: buildWorkspaces(),
		audit: [],
		...overrides,
	};
}

function buildJoinRequest(
	overrides: Partial<WorkspaceJoinRequestRow> = {},
): WorkspaceJoinRequestRow {
	return {
		joinRequestId: '019a3dce-2000-7000-8000-0000000000j1',
		requesterPersonId: '019a3dce-2000-7000-8000-0000000000p1',
		requesterLabel: 'Grace Example',
		requestedRole: 'workspace_member',
		note: null,
		state: 'pending',
		resolutionReason: null,
		...overrides,
	};
}

function buildJoinRequestsProps(
	overrides: Partial<WorkspaceJoinRequestsSectionProps> = {},
): WorkspaceJoinRequestsSectionProps {
	return {
		requests: [],
		hasMore: false,
		onLoadMore: vi.fn(),
		onDecide: vi.fn(),
		...overrides,
	};
}

describe('WorkspacesPanel loading, empty and error states in real Chromium', () => {
	it.each(LAYOUT_VIEWPORTS)(
		'loads more workspaces once per request on $label',
		async ({ viewport }) => {
			await page.viewport(viewport.width, viewport.height);
			const workspaces = buildWorkspaces().slice(1);
			const onLoadMore = vi.fn();
			const renderPanel = (loadingMore: boolean): ReactElement =>
				inShell(
					createElement(
						WorkspacesPanel,
						buildPanelProps({
							workspaces,
							membershipStatus: buildManagerOfFirstWorkspace(workspaces),
							workspacesPagination: { hasMore: true, loadingMore, onLoadMore },
						}),
					),
				);
			const { rerender } = mountInBrowser(renderPanel(false));
			const button = page.getByRole('button', { name: 'Load more workspaces', exact: true });
			await expect.element(page.getByText('Active Workspaces (2+)')).toBeVisible();
			await expect.element(button).toBeVisible();
			await document.fonts.ready;
			expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
			await userEvent.click(button);
			expect(onLoadMore).toHaveBeenCalledOnce();

			rerender(renderPanel(true));
			const pending = page.getByRole('button', { name: 'Loading more workspaces…', exact: true });
			await expect.element(pending).toBeVisible();
			await expect.element(pending).toBeDisabled();
			expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
			await userEvent.click(pending, { force: true });
			expect(onLoadMore).toHaveBeenCalledOnce();
		},
	);

	it('marks loading rows busy and disables the in-flight revoke against real clicks and keys', async () => {
		const onSubmit = vi.fn();
		const { container } = mountInBrowser(
			inShell(
				createElement(
					WorkspacesPanel,
					buildPanelProps({
						loading: true,
						machineRevoke: { value: ENROLLMENT_ID, revoking: true, onSubmit },
					}),
				),
			),
		);

		await expect
			.element(page.getByRole('row', { name: 'Loading workspaces' }))
			.toHaveAttribute('aria-busy', 'true');
		await expect
			.element(page.getByRole('row', { name: 'Loading change records' }))
			.toHaveAttribute('aria-busy', 'true');
		expect(container.querySelectorAll('[data-workspace-row]')).toHaveLength(0);

		const revoke = page.getByRole('button', { name: 'Revoking…' });
		await expect.element(revoke).toBeDisabled();
		await expect.element(page.getByLabelText('Enrollment ID')).toBeDisabled();
		await userEvent.click(revoke, { force: true });
		revoke.element().focus();
		expect(document.activeElement).not.toBe(revoke.element());
		await userEvent.keyboard('{Enter}');

		expect(onSubmit).not.toHaveBeenCalled();
		expect(page.getByRole('alertdialog').elements()).toHaveLength(0);
	});

	it('renders zero workspaces, zero change records and zero join requests as visible empty rows', async () => {
		mountInBrowser(
			inShell(
				createElement(
					'div',
					null,
					createElement(WorkspacesPanel, buildPanelProps({ workspaces: [], audit: [] })),
					createElement(WorkspaceJoinRequestsSection, buildJoinRequestsProps()),
				),
			),
		);

		await expect.element(page.getByText('Active Workspaces (0)')).toBeVisible();
		const noWorkspaces = page.getByRole('cell', { name: 'No active workspaces yet.' });
		await expect.element(noWorkspaces).toBeVisible();
		expect(noWorkspaces.element().getBoundingClientRect().height).toBeGreaterThan(20);
		await expect.element(page.getByRole('cell', { name: 'No change records yet.' })).toBeVisible();
		await expect.element(page.getByText('No join requests.')).toBeVisible();
		expect(page.getByRole('button', { name: /Approve join request/u }).elements()).toHaveLength(0);
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
	});

	it('shows error feedback as visible status and alert copy without leaving controls stuck busy', async () => {
		const onSubmit = vi.fn();
		const { container } = mountInBrowser(
			inShell(
				createElement(
					'div',
					null,
					createElement(
						WorkspacesPanel,
						buildPanelProps({
							statusMessage: 'Workspaces could not be loaded. Try again.',
							statusTone: 'destructive',
							machineRevoke: { onSubmit },
						}),
					),
					createElement(
						WorkspaceJoinRequestsSection,
						buildJoinRequestsProps({ loadError: 'Central is unavailable.' }),
					),
				),
			),
		);

		const status = page.getByRole('status').filter({ hasText: 'Workspaces could not be loaded' });
		await expect.element(status).toBeVisible();
		await expect.element(status).toHaveAttribute('aria-live', 'polite');
		const joinError = page
			.getByRole('alert')
			.filter({ hasText: 'Join requests could not be loaded' });
		await expect.element(joinError).toBeVisible();
		await expect.element(joinError).toHaveTextContent('Central is unavailable.');
		expect(page.getByText('No join requests.').elements()).toHaveLength(0);

		expect(container.querySelector('[aria-busy="true"]')).toBeNull();
		await expect.element(page.getByRole('button', { name: 'New workspace' })).toBeEnabled();
		await expect.element(page.getByRole('button', { name: 'Revoke machine' })).toBeEnabled();
		await expect.element(page.getByLabelText('Enrollment ID')).toBeEnabled();
	});
});

it.each(LAYOUT_VIEWPORTS)(
	'keeps the machine summary and host navigation usable on $label',
	async ({ viewport }): Promise<void> => {
		await page.viewport(viewport.width, viewport.height);
		const onOpenMachines = vi.fn();
		const machinesHref = 'https://admin.example.test/fleet/machines';
		const render = (view: WorkspacesMachinesSummaryView): ReactElement =>
			inShell(
				createElement(
					WorkspacesPanel,
					buildPanelProps({
						workspaces: [],
						machinesSummary: { view, machinesHref, onOpenMachines },
						machineRevokePicker: {
							authority: { kind: 'can_manage' },
							machines: [],
							onRevoke: vi.fn(),
						},
					}),
				),
			);
		const { rerender } = mountInBrowser(render({ kind: 'loading' }));
		const summary = page.getByRole('region', { name: 'Machines', exact: true });
		const empty = summary.getByText('No machines enrolled yet.');
		await expect
			.element(summary.getByRole('status', { name: 'Loading machines summary' }))
			.toHaveAttribute('aria-busy', 'true');
		await expect.element(empty).not.toBeInTheDocument();
		rerender(render({ kind: 'unavailable', message: 'Cannot load machines.' }));
		await expect.element(summary.getByRole('alert')).toHaveTextContent('Cannot load machines.');
		await expect.element(empty).not.toBeInTheDocument();
		rerender(render({ kind: 'ready', activeCount: 0, connectedCount: 0, revokedCount: 0 }));
		await expect.element(empty).toBeVisible();
		const counts = {
			kind: 'ready',
			activeCount: 3,
			connectedCount: 2,
			revokedCount: 1,
		} satisfies WorkspacesMachinesSummaryView;
		rerender(render(counts));
		await expect.element(summary.getByText('3 active', { exact: true })).toBeVisible();
		rerender(render({ ...counts, hasMore: true }));
		await expect.element(summary.getByText('3+ active', { exact: true })).toBeVisible();
		await expect.element(summary.getByText('2+ connected', { exact: true })).toBeVisible();
		await expect.element(summary.getByText('1+ revoked', { exact: true })).toBeVisible();
		const picker = page.getByText('No active machines to revoke.');
		await expect.element(picker).toBeVisible();
		expect(summary.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
			picker.element().getBoundingClientRect().top,
		);
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
		expect(summary.element().scrollWidth).toBeLessThanOrEqual(summary.element().clientWidth);
		const link = summary.getByRole('link', { name: /Open Machines & Map/iu });
		await expect.element(link).toHaveAttribute('href', machinesHref);
		await userEvent.click(link);
		expect(onOpenMachines).toHaveBeenCalledOnce();
		link.element().focus();
		await userEvent.keyboard('{Enter}');
		expect(onOpenMachines).toHaveBeenCalledTimes(2);
		await userEvent.keyboard(' ');
		expect(onOpenMachines).toHaveBeenCalledTimes(2);
		// Observe bubbling after the host handler, then cancel native navigation to keep the test page.
		const prevented: boolean[] = [];
		document.addEventListener(
			'click',
			(event: MouseEvent): void => {
				prevented.push(event.defaultPrevented);
				event.preventDefault();
			},
			{ once: true },
		);
		link
			.element()
			.dispatchEvent(
				new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true, button: 0 }),
			);
		expect(prevented).toEqual([false]);
		expect(onOpenMachines).toHaveBeenCalledTimes(2);
	},
);

it('keeps change details, a single-line timestamp and Copy ID inside the phone page', async (): Promise<void> => {
	await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
	const audit = {
		id: '0195a3f1-0000-7000-8000-0000000000a1',
		when: 'Nov 30, 2026 at 7:37 AM',
		whenIso: '2026-11-30T12:37:00Z',
		actor: 'owner@example.test',
		change: 'workspaceCreated',
		target: 'sunstack',
	};
	const onCopyWorkspaceId = vi.fn();
	const props = buildPanelProps({ workspaces: [], audit: [audit], onCopyWorkspaceId });
	const { container, rerender } = mountInBrowser(inShell(createElement(WorkspacesPanel, props)));
	const table = requireElement(container.querySelector('#change-records'), 'change records');
	const checkWidth = (): void => {
		expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
		expect(table.scrollWidth).toBeLessThanOrEqual(table.clientWidth);
		const wrapper = requireElement(table.parentElement, 'table scroll container');
		expect(wrapper.scrollWidth).toBeLessThanOrEqual(wrapper.clientWidth);
	};
	checkWidth();
	const records = page.elementLocator(table);
	const visibleHeaders = (): readonly (string | null)[] =>
		Array.from(table.querySelectorAll('th'))
			.filter((head) => getComputedStyle(head).display !== 'none')
			.map((head) => head.textContent);
	expect(visibleHeaders()).toEqual(['Change']);
	const visibleCells = Array.from(table.querySelectorAll('[data-change-record-row] td')).filter(
		(item) => getComputedStyle(item).display !== 'none',
	);
	expect(visibleCells).toHaveLength(1);
	const cell = page.elementLocator(requireElement(visibleCells[0] ?? null, 'change cell'));
	await expect.element(cell).toHaveTextContent('Workspace created');
	await expect.element(cell).toHaveTextContent(audit.actor);
	const target = cell.getByText(audit.target, { exact: true });
	const time = cell.getByText(audit.when, { exact: true });
	const copy = cell.getByRole('button', { name: `Copy change record ID ${audit.id}` });
	await expect.element(time).toHaveAttribute('datetime', audit.whenIso);
	expect(time.element().getBoundingClientRect().height).toBeLessThan(28);
	await expect.element(target).toBeVisible();
	await expect.element(time).toBeVisible();
	await expect.element(copy).toBeVisible();
	const checkFlushId = (): void => {
		const code = requireElement(copy.element().querySelector('code'), 'change ID');
		expect(getComputedStyle(copy.element()).paddingLeft).toBe('0px');
		expect(code.getBoundingClientRect().left).toBeCloseTo(
			copy.element().getBoundingClientRect().left,
			1,
		);
	};
	checkFlushId();
	for (const item of [target, time, copy]) {
		const box = item.element().getBoundingClientRect();
		expect(box.left).toBeGreaterThanOrEqual(0);
		expect(box.right).toBeLessThanOrEqual(PHONE_VIEWPORT.width);
	}
	await userEvent.click(copy);
	expect(onCopyWorkspaceId).toHaveBeenCalledExactlyOnceWith(audit.id);
	await page.viewport(DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
	await expect.poll(visibleHeaders).toEqual(['When', 'Actor', 'Change', 'Target', 'ID']);
	await expect.poll(() => table.querySelectorAll('time').length).toBe(1);
	const desktopCopy = records.getByRole('button', { name: `Copy change record ID ${audit.id}` });
	expect(Number.parseFloat(getComputedStyle(desktopCopy.element()).paddingLeft)).toBeGreaterThan(0);
	rerender(inShell(createElement(WorkspacesPanel, { ...props, isPhone: true })));
	await expect.element(copy).toBeVisible();
	checkFlushId();
	rerender(inShell(createElement(WorkspacesPanel, props)));
	const desktopTime = records.getByText(audit.when, { exact: true });
	await expect.element(desktopTime).toBeVisible();
	expect(desktopTime.element().getBoundingClientRect().height).toBeLessThan(28);
	await page.viewport(PHONE_VIEWPORT.width, PHONE_VIEWPORT.height);
	await expect.element(copy).toBeVisible();
	for (const state of [{ loading: true }, { auditRestricted: true }, { audit: [] }]) {
		rerender(inShell(createElement(WorkspacesPanel, { ...props, ...state })));
		checkWidth();
	}
});

describe('WorkspacesPanel revoke confirmation keyboard and focus in real Chromium', () => {
	it('uses the supplied picker in place of manual entry and links to the host people page', async (): Promise<void> => {
		const onSubmit = vi.fn();
		const onRevoke = vi.fn();
		const peopleHref = 'https://admin.example.test/people';
		const props = buildPanelProps({
			showPeopleLink: true,
			peopleHref,
			machineRevoke: { onSubmit },
			machineRevokePicker: {
				authority: { kind: 'can_manage' },
				machines: [
					{
						machineId: 'machine-1',
						enrollmentId: ENROLLMENT_ID,
						label: 'Lab laptop',
						state: 'active',
						enrollmentGeneration: 1,
						presence: { kind: 'unknown' },
						createdAtMillis: 1,
						updatedAtMillis: 1,
						allowedWorkspaces: [],
					},
				],
				onRevoke,
			},
		});
		const manual = buildPanelProps({
			showPeopleLink: true,
			machineRevoke: { value: ENROLLMENT_ID, armDelayMs: 0, onSubmit },
		});
		const { rerender } = mountInBrowser(inShell(createElement(WorkspacesPanel, manual)));
		const people = page.getByRole('main').getByRole('link', { name: 'People' });
		await expect.element(people).toHaveAttribute('href', '/people');
		await userEvent.click(page.getByRole('button', { name: 'Revoke machine' }));
		await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument();
		await userEvent.click(page.getByRole('button', { name: 'Confirm revoke' }));
		await expect.element(page.getByRole('alertdialog')).toBeVisible();
		rerender(inShell(createElement(WorkspacesPanel, props)));
		await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument();
		await expect.element(people).toHaveAttribute('href', peopleHref);
		await expect.element(page.getByLabelText('Enrollment ID')).not.toBeInTheDocument();
		await userEvent.click(page.getByRole('radio', { name: /Lab laptop/u }));
		await userEvent.click(page.getByRole('button', { name: 'Revoke selected machine' }));
		await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument();
		await userEvent.click(page.getByRole('button', { name: 'Confirm revoke' }));
		const dialog = page.getByRole('alertdialog', { name: 'Revoke Lab laptop?' });
		await expect.element(dialog).toHaveTextContent(ENROLLMENT_ID);
		expect(onRevoke).not.toHaveBeenCalled();
		await userEvent.click(dialog.getByRole('button', { name: 'Revoke machine' }));
		expect(onRevoke).toHaveBeenCalledExactlyOnceWith(ENROLLMENT_ID);
		rerender(inShell(createElement(WorkspacesPanel, manual)));
		await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument();
		expect(onSubmit).not.toHaveBeenCalled();
	});

	it('focuses the trigger from Enter, arms from the keyboard, closes it with Escape without revoking, then confirms from the keyboard', async () => {
		const onSubmit = vi.fn();
		mountInBrowser(
			inShell(
				createElement(
					WorkspacesPanel,
					buildPanelProps({ machineRevoke: { armDelayMs: 0, onSubmit } }),
				),
			),
		);
		const enrollmentInput = page.getByLabelText('Enrollment ID');

		await userEvent.click(enrollmentInput);
		await userEvent.keyboard(ENROLLMENT_ID);
		await userEvent.keyboard('{Enter}');
		await expect.element(page.getByRole('button', { name: 'Revoke machine' })).toHaveFocus();
		await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument();
		await userEvent.keyboard('{Enter}');
		await expect.element(page.getByRole('button', { name: 'Confirm revoke' })).toHaveFocus();
		await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument();
		await userEvent.keyboard('{Enter}');

		const dialog = page.getByRole('alertdialog', { name: 'Revoke machine enrollment?' });
		await expect.element(dialog).toBeVisible();
		await expect.element(dialog.getByText(ENROLLMENT_ID)).toBeVisible();
		await expect.element(dialog.getByRole('button', { name: 'Cancel' })).toHaveFocus();

		await userEvent.keyboard('{Escape}');

		await expect.element(dialog).not.toBeInTheDocument();
		expect(onSubmit).not.toHaveBeenCalled();
		await expect.poll(() => document.activeElement === document.body).toBe(false);
		await expect.element(enrollmentInput).toHaveValue(ENROLLMENT_ID);

		page.getByRole('button', { name: 'Revoke machine' }).element().focus();
		await userEvent.keyboard('{Enter}');
		await expect.element(page.getByRole('button', { name: 'Confirm revoke' })).toHaveFocus();
		await userEvent.keyboard('{Enter}');
		await expect.element(dialog).toBeVisible();
		const confirm = dialog.getByRole('button', { name: 'Revoke machine' });
		await expect.element(dialog.getByRole('button', { name: 'Cancel' })).toHaveFocus();
		await expect.element(confirm).toBeEnabled();
		confirm.element().focus();
		await expect.element(confirm).toHaveFocus();
		await userEvent.keyboard('{Enter}');

		expect(onSubmit).toHaveBeenCalledExactlyOnceWith(ENROLLMENT_ID);
		await expect.element(dialog).not.toBeInTheDocument();
	});
});

describe('WorkspaceJoinRequestsSection busy and disabled states in real Chromium', () => {
	it('disables decisions for busy and archived requests and refuses real clicks and keys', async () => {
		const onDecide = vi.fn();
		const busyRequest = buildJoinRequest();
		const readyRequest = buildJoinRequest({
			joinRequestId: '019a3dce-2000-7000-8000-0000000000j2',
			requesterLabel: 'Linus Example',
		});
		const render = (archived: boolean): ReactElement =>
			inShell(
				createElement(
					WorkspaceJoinRequestsSection,
					buildJoinRequestsProps({
						requests: [busyRequest, readyRequest],
						busyRequestIds: new Set([busyRequest.joinRequestId]),
						archived,
						onDecide,
					}),
				),
			);
		const { rerender } = mountInBrowser(render(false));
		const busyApprove = page.getByRole('button', {
			name: 'Approve join request from Grace Example',
		});
		const busyDecline = page.getByRole('button', {
			name: 'Decline join request from Grace Example',
		});
		const readyApprove = page.getByRole('button', {
			name: 'Approve join request from Linus Example',
		});

		await expect.element(busyApprove).toBeDisabled();
		await expect.element(busyDecline).toBeDisabled();
		await userEvent.click(busyApprove, { force: true });
		await userEvent.click(busyDecline, { force: true });
		expect(onDecide).not.toHaveBeenCalled();

		readyApprove.element().focus();
		await expect.element(readyApprove).toHaveFocus();
		await userEvent.keyboard('{Enter}');
		expect(onDecide).toHaveBeenCalledExactlyOnceWith(readyRequest.joinRequestId, 'approve');

		rerender(render(true));
		await expect.element(readyApprove).toBeDisabled();
		await userEvent.click(readyApprove, { force: true });
		readyApprove.element().focus();
		expect(document.activeElement).not.toBe(readyApprove.element());
		await userEvent.keyboard('{Enter}');
		expect(onDecide).toHaveBeenCalledTimes(1);
	});
});

describe('Workspaces long content in real Chromium', () => {
	it.each(LAYOUT_VIEWPORTS)(
		'keeps long workspace names, descriptions and join request actions inside the $label page',
		async ({ viewport }) => {
			await page.viewport(viewport.width, viewport.height);
			const workspaces = buildWorkspaces();
			const { container } = mountInBrowser(
				inShell(
					createElement(
						'div',
						null,
						createElement(
							WorkspacesPanel,
							buildPanelProps({
								workspaces,
								membershipStatus: buildManagerOfFirstWorkspace(workspaces),
								onOpenMembers: vi.fn(),
								onJoinWorkspaceAsOwner: vi.fn(),
								machineRevoke: { onSubmit: vi.fn() },
							}),
						),
						createElement(
							WorkspaceJoinRequestsSection,
							buildJoinRequestsProps({
								requests: [
									buildJoinRequest({
										requesterLabel: `Requester ${'with-a-very-long-display-name-'.repeat(4)}end`,
										note: `Please add me: ${'I maintain the release tooling for this workspace. '.repeat(5)}`,
									}),
								],
							}),
						),
					),
				),
			);

			expect(readHorizontalPageOverflow()).toBeLessThanOrEqual(0);
			const longName = requireElement(
				container.querySelector('[data-workspace-name]'),
				'the long workspace name',
			);
			expect(longName.textContent).toBe(LONG_WORKSPACE_NAME);
			expect(longName.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
			expect(longName.scrollWidth).toBeLessThanOrEqual(longName.clientWidth);

			const joinRequest = requireElement(
				container.querySelector('[data-sb-join-request]'),
				'the join request',
			);
			const decisionButtons = [...joinRequest.querySelectorAll('button')];
			expect(decisionButtons).toHaveLength(2);
			const [decline, approve] = decisionButtons.map((button) => button.getBoundingClientRect());
			if (decline === undefined || approve === undefined) throw new Error('Expected two actions');
			expect(rectanglesOverlap(decline, approve)).toBe(false);
			expect(approve.right).toBeLessThanOrEqual(joinRequest.getBoundingClientRect().right);

			const memberAction = page.getByRole('button', { name: `Members of ${LONG_WORKSPACE_NAME}` });
			await expect.element(memberAction).toBeVisible();
			expect(memberAction.element().getBoundingClientRect().right).toBeLessThanOrEqual(
				window.innerWidth,
			);
		},
	);
});
