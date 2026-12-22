import {
	WorkspacesPanel,
	type WorkspaceMemberCandidate,
} from '@agent-collaboration/switchboard-auth-ui';
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, vi } from 'vitest';

import {
	useWorkspaceMembersController,
	type WorkspaceMembersController,
} from '#sign-in-core/pages/islands/workspace-members-controller';
import type { OrganizationWorkspace } from '#sign-in-core/person-link/person-link-calls';
import type {
	WorkspaceJoinRequestPort,
	WorkspaceMembershipPort,
	WorkspaceTransportOutcome,
} from '#sign-in-core/person-link/workspace-membership-client';
import {
	workspaceJoinRequestOpSchema,
	workspaceJoinRequestReplySchema,
	workspaceMembershipReplySchema,
	workspaceMembershipRequestSchema,
	type CallerWorkspaceMembership,
	type WorkspaceJoinRequestOp,
	type WorkspaceJoinRequestRecord,
	type WorkspaceJoinRequestReply,
	type WorkspaceMemberRecord,
	type WorkspaceMembershipReply,
	type WorkspaceMembershipRequest,
} from '#sign-in-core/person-link/workspace-membership-wire';

/**
 * Test-only harness for the workspace members controller's unit tests: central behind typed
 * in-memory 0028 ports, a host page that renders the real `WorkspacesPanel` and members sheet,
 * and the page actions the tests drive. Never imported by production code.
 */
import { openDialogAndAdvanceGuard } from './confirmation-test-harness';

/** A canonical lowercase UUIDv7 ending in `suffix` (hex). */
export function uuid7(suffix: string): string {
	return `019a3dce-2000-7000-8000-${suffix.padStart(12, '0')}`;
}

export const researchWorkspaceId = uuid7('c1');
export const releaseWorkspaceId = uuid7('c2');
export const createdAt = '2026-12-06T10:00:00Z';

export const person = {
	viewer: uuid7('b1'),
	grace: uuid7('b2'),
	linus: uuid7('b3'),
	joan: uuid7('b4'),
	rae: uuid7('b5'),
} as const;

export const membership = {
	viewer: uuid7('d1'),
	grace: uuid7('d2'),
	linus: uuid7('d3'),
	joan: uuid7('d4'),
	releaseViewer: uuid7('d5'),
	releaseRae: uuid7('d6'),
	selfJoin: uuid7('d7'),
} as const;

export const workspaces: readonly OrganizationWorkspace[] = [
	{ workspaceId: researchWorkspaceId, name: 'research', description: '', state: 'active' },
	{ workspaceId: releaseWorkspaceId, name: 'release', description: '', state: 'active' },
];

const people: Readonly<Record<string, string>> = {
	[person.viewer]: 'Vera Viewer',
	[person.grace]: 'Grace Manager',
	[person.linus]: 'Linus Operator',
	[person.joan]: 'Joan Candidate',
	[person.rae]: 'Rae Release',
};

export function memberRecord(
	personId: string,
	role: WorkspaceMemberRecord['role'],
	membershipId: string,
	workspaceId = researchWorkspaceId,
): WorkspaceMemberRecord {
	return {
		membershipId,
		workspaceId,
		personId,
		role,
		state: 'active',
		addedVia: 'invite',
		addedByPersonId: person.viewer,
		createdAt,
		updatedAt: createdAt,
	};
}

export const researchMembers: readonly WorkspaceMemberRecord[] = [
	memberRecord(person.viewer, 'workspaceManager', membership.viewer),
	memberRecord(person.grace, 'workspaceManager', membership.grace),
	memberRecord(person.linus, 'workspaceOperator', membership.linus),
];

export const releaseMembers: readonly WorkspaceMemberRecord[] = [
	memberRecord(person.viewer, 'workspaceManager', membership.releaseViewer, releaseWorkspaceId),
	memberRecord(person.rae, 'workspaceOperator', membership.releaseRae, releaseWorkspaceId),
];

export function pendingJoinRequest(
	joinRequestId: string,
	requesterPersonId: string,
): WorkspaceJoinRequestRecord {
	return {
		joinRequestId,
		workspaceId: researchWorkspaceId,
		requesterPersonId,
		requestedRole: 'workspaceOperator',
		note: null,
		state: 'pending',
		resolutionReason: null,
		decidedByPersonId: null,
		decidedAt: null,
		expiresAt: createdAt,
		createdAt,
		updatedAt: createdAt,
	};
}

type Scripted<Value> = Value | Promise<Value>;

export type MembershipScript = (
	request: WorkspaceMembershipRequest,
	attempt: number,
) => Scripted<WorkspaceTransportOutcome<WorkspaceMembershipReply>>;

export type JoinRequestScript = (
	request: WorkspaceJoinRequestOp,
	attempt: number,
) => Scripted<WorkspaceJoinRequestReply>;

export interface StandInCentral {
	readonly membershipPort: WorkspaceMembershipPort;
	readonly joinRequestPort: WorkspaceJoinRequestPort;
	readonly sent: WorkspaceMembershipRequest[];
	readonly joinRequestsSent: WorkspaceJoinRequestOp[];
	readonly renewals: () => number;
}

/**
 * Central behind typed in-memory ports: every request and reply is checked against the wire. A
 * script may answer with a promise, so a test can hold one reply with explicit resolvers.
 */
export function standInCentral(props: {
	readonly callerMemberships: Readonly<Record<string, CallerWorkspaceMembership>>;
	readonly membership: MembershipScript;
	readonly joinRequest?: JoinRequestScript;
	/** Each link renewal after a step-up waits for this, so a test can act mid-renewal. */
	readonly renewal?: () => Promise<void>;
}): StandInCentral {
	const sent: WorkspaceMembershipRequest[] = [];
	const joinRequestsSent: WorkspaceJoinRequestOp[] = [];
	let renewals = 0;
	const attempts = (request: object): number =>
		[...sent, ...joinRequestsSent].filter(
			(earlier) => JSON.stringify(earlier) === JSON.stringify(request),
		).length;
	return {
		membershipPort: {
			send: async (request): Promise<WorkspaceTransportOutcome<WorkspaceMembershipReply>> => {
				const parsed = workspaceMembershipRequestSchema.parse(request);
				sent.push(parsed);
				const outcome = await props.membership(parsed, attempts(parsed));
				return outcome.kind === 'answered'
					? { kind: 'answered', reply: workspaceMembershipReplySchema.parse(outcome.reply) }
					: outcome;
			},
			renewAfterSecondFactor: async (): Promise<void> => {
				renewals += 1;
				await props.renewal?.();
			},
			listCallerMemberships: async () => ({
				kind: 'listed',
				entries: Object.entries(props.callerMemberships).map(([workspaceId, callerMembership]) => ({
					workspaceId,
					callerMembership,
				})),
			}),
		},
		joinRequestPort: {
			send: async (request): Promise<WorkspaceTransportOutcome<WorkspaceJoinRequestReply>> => {
				const parsed = workspaceJoinRequestOpSchema.parse(request);
				joinRequestsSent.push(parsed);
				if (props.joinRequest === undefined) throw new Error(`Unscripted ${parsed.operation}`);
				const reply = await props.joinRequest(parsed, attempts(parsed));
				return { kind: 'answered', reply: workspaceJoinRequestReplySchema.parse(reply) };
			},
			renewAfterSecondFactor: async (): Promise<void> => {
				renewals += 1;
				await props.renewal?.();
			},
		},
		sent,
		joinRequestsSent,
		renewals: (): number => renewals,
	};
}

export const secondFactorRequired = {
	kind: 'answered',
	reply: { result: 'refused', reason: { kind: 'secondFactorRequired', withinSeconds: 900 } },
} as const;

export function answered(
	reply: WorkspaceMembershipReply,
): WorkspaceTransportOutcome<WorkspaceMembershipReply> {
	return { kind: 'answered', reply };
}

export function membersPageOf(
	members: readonly WorkspaceMemberRecord[],
	next: { readonly workspaceId: string; readonly membershipId: string } | null = null,
): WorkspaceTransportOutcome<WorkspaceMembershipReply> {
	return answered({ result: 'membersPage', members: [...members], next });
}

export const noJoinRequests: JoinRequestScript = () => ({
	result: 'workspaceRequestsPage',
	requests: [],
	next: null,
});

let root: Root;
/** The host's controller after its latest commit, reported from an effect. */
export const observed: { controller: WorkspaceMembersController | null } = { controller: null };
let nextIdNumber = 0;

/** A fresh root per test in the calling file, unmounted after it. */
export function useMembersRoot(): void {
	beforeEach(() => {
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
		document.body.replaceChildren();
		const container = document.createElement('div');
		document.body.append(container);
		root = createRoot(container);
		observed.controller = null;
		nextIdNumber = 0x200;
	});
	afterEach(async () => {
		await React.act(async (): Promise<void> => {
			root.unmount();
		});
		vi.unstubAllGlobals();
	});
}

interface HostProps {
	readonly central: StandInCentral;
	readonly confirmSecondFactor: () => Promise<boolean>;
	readonly canJoinAsOwner?: boolean;
	readonly addMemberCandidates?: readonly WorkspaceMemberCandidate[];
	readonly onController: (controller: WorkspaceMembersController) => void;
}

function Host(props: HostProps): React.ReactElement {
	const [status, setStatus] = React.useState('');
	const onStatus = React.useCallback((message: string): void => setStatus(message), []);
	const controller = useWorkspaceMembersController({
		membershipPort: props.central.membershipPort,
		joinRequestPort: props.central.joinRequestPort,
		workspaces,
		viewerPersonId: person.viewer,
		canJoinAsOwner: props.canJoinAsOwner === true,
		confirmSecondFactor: props.confirmSecondFactor,
		nextId: (): string => {
			nextIdNumber += 1;
			return uuid7(nextIdNumber.toString(16));
		},
		stepUpSlot: undefined,
		onStatus,
		describePerson: (personId) => {
			const displayName = people[personId];
			return displayName === undefined ? undefined : { displayName, email: null };
		},
		...(props.addMemberCandidates === undefined
			? {}
			: { addMemberCandidates: props.addMemberCandidates }),
	});
	const { onController } = props;
	React.useEffect(() => {
		onController(controller);
	});
	return React.createElement(WorkspacesPanel, {
		// As the page does: the rows are the workspaces this caller may see (R8).
		workspaces: controller.visibleWorkspaces.map((workspace) => ({
			id: workspace.workspaceId,
			name: workspace.name,
			description: workspace.description,
			status: workspace.state,
		})),
		audit: [],
		statusMessage: status,
		statusTone: 'info',
		...controller.panelProps,
	});
}

export async function renderHost(props: Omit<HostProps, 'onController'>): Promise<void> {
	await React.act(async (): Promise<void> => {
		root.render(
			React.createElement(Host, {
				...props,
				onController: (controller: WorkspaceMembersController): void => {
					observed.controller = controller;
				},
			}),
		);
	});
}

/** Lets chained replies run, one act-wrapped microtask turn at a time; never a real-time sleep. */
export async function until(
	description: string,
	condition: () => boolean,
	turns = 200,
): Promise<void> {
	if (condition()) return;
	if (turns === 0) throw new Error(`Never happened: ${description}`);
	await React.act(async (): Promise<void> => {
		await Promise.resolve();
	});
	await until(description, condition, turns - 1);
}

/** Runs `turns` act-wrapped microtask turns, for asserting that nothing more happens. */
export async function settle(turns = 50): Promise<void> {
	for (let turn = 0; turn < turns; turn += 1) {
		await React.act(async (): Promise<void> => {
			await Promise.resolve();
		});
	}
}

function buttonNamed(name: string, scope: ParentNode): HTMLButtonElement | undefined {
	return Array.from(scope.querySelectorAll('button')).find(
		(button) => button.getAttribute('aria-label') === name || button.textContent?.trim() === name,
	);
}

export async function click(name: string, scope: ParentNode = document): Promise<void> {
	await until(`button ${name}`, () => buttonNamed(name, scope) !== undefined);
	const button = buttonNamed(name, scope);
	await React.act(async (): Promise<void> => {
		button?.click();
	});
}

export async function changeSelectElement(select: HTMLSelectElement, value: string): Promise<void> {
	// The prototype's own setter, as a browser sets it, so React's value tracker sees the change.
	const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
	await React.act(async (): Promise<void> => {
		descriptor?.set?.call(select, value);
		select.dispatchEvent(new Event('change', { bubbles: true }));
	});
}

export function roleSelect(displayName: string): HTMLSelectElement | null {
	return document.querySelector<HTMLSelectElement>(`select[aria-label="Role for ${displayName}"]`);
}

export async function changeRole(displayName: string, value: string): Promise<void> {
	const select = roleSelect(displayName);
	if (select === null) throw new Error(`Missing role select for ${displayName}`);
	const demoting = select.value === 'workspace_manager' && value === 'workspace_operator';
	if (!demoting) return changeSelectElement(select, value);
	await openDialogAndAdvanceGuard(() => changeSelectElement(select, value));
	await click('Demote to Operator');
}

export function memberRow(membershipId: string): Element | null {
	return document.querySelector(`[data-workspace-member-row="${membershipId}"]`);
}

export async function armDestructiveButton(
	name: string,
	scope: ParentNode = document,
): Promise<void> {
	await until(`button ${name}`, () => buttonNamed(name, scope) !== undefined);
	vi.useFakeTimers();
	try {
		const trigger = buttonNamed(name, scope);
		if (!trigger) throw new Error('Missing ' + name);
		await click(name, scope);
		await React.act(async () => {
			trigger.click();
		});
		await React.act(async () => {
			trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
			trigger.click();
		});
		if (
			trigger.getAttribute('data-sb-confirm-phase') !== 'arming' ||
			document.querySelector('[role="alertdialog"]')
		)
			throw new Error('Rapid activation bypassed arming for ' + name);
		await React.act(async (): Promise<void> => {
			vi.advanceTimersByTime(180);
		});
	} finally {
		vi.useRealTimers();
	}
}

export async function removeMember(membershipId: string): Promise<void> {
	const row = memberRow(membershipId);
	if (row === null) throw new Error(`Missing member row ${membershipId}`);
	await armDestructiveButton('Remove', row);
	await openDialogAndAdvanceGuard(() => click('Confirm remove', row));
	await click('Remove member');
}

export async function leaveWorkspace(): Promise<void> {
	await armDestructiveButton('Leave workspace');
	await openDialogAndAdvanceGuard(() => click('Confirm leave'));
	const dialog = document.querySelector('[role="alertdialog"]');
	if (dialog === null) throw new Error('Missing leave dialog');
	await click('Leave workspace', dialog);
}

export async function closeSheet(): Promise<void> {
	const close = document.querySelector<HTMLButtonElement>('[data-slot="sheet-close"]');
	if (close === null) throw new Error('Missing sheet close button');
	await React.act(async (): Promise<void> => {
		close.click();
	});
	await until(
		'the sheet closed',
		() => document.querySelector('[data-sb-workspace-members]') === null,
	);
}

export function statusText(): string {
	return document.getElementById('status')?.textContent ?? '';
}

export function refusalBanner(): Element | null {
	return document.querySelector('[data-sb-membership-refusal]');
}

export function workspaceRow(workspaceId: string): Element | null {
	return document.querySelector(`[data-workspace-row="${workspaceId}"]`);
}

export function openSheetWorkspaceId(): string | null {
	return (
		document
			.querySelector('[data-sb-workspace-members]')
			?.getAttribute('data-sb-workspace-members') ?? null
	);
}

export async function openMembers(name: 'research' | 'release', loadedRow: string): Promise<void> {
	await click(`Members of ${name}`);
	await until(`${name} members loaded`, () => memberRow(loadedRow) !== null);
}
