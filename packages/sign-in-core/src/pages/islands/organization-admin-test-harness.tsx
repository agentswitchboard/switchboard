/**
 * Test-only harness for the organization admin island's unit tests: central behind a scripted
 * person link, the island's own root, and the page actions the tests drive. Never imported by
 * production code.
 */
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, vi } from 'vitest';
import { z } from 'zod';

import {
	OrganizationAdmin,
	type OrganizationAdminProps,
} from '#sign-in-core/pages/islands/organization-admin';
import type {
	OrganizationAdminPorts,
	PersonLinkConnection,
	SecondFactorCode,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import type {
	PersonLinkSocketEvent,
	MachineHandoffPublicKeyWire,
	OnboardingChallengeWire,
} from '#sign-in-core/person-link/person-link-calls';
import type { CallerWorkspaceMembership } from '#sign-in-core/person-link/workspace-membership-wire';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

import { openDialogAndAdvanceGuard } from './confirmation-test-harness';
import { armDestructiveButton } from './workspace-members-test-harness';

export const organizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1');
export const firstOperationId = '019a3dce-2000-7000-8000-0000000000a2';
export const createdAtMillis = Date.UTC(2026, 10, 22, 9, 30);
export const timestamp = new Date(createdAtMillis).toISOString();

let root: Root;
let rootUnmounted = false;
/** A fresh root per test in the calling file, unmounted after it. */
export function useAdminRoot(): void {
	beforeEach(() => {
		vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
		document.body.replaceChildren();
		const container = document.createElement('div');
		document.body.append(container);
		root = createRoot(container);
		rootUnmounted = false;
	});
	afterEach(async () => {
		await unmountAdminRoot();
		vi.unstubAllGlobals();
	});
}

/** Unmounts the page mid-test, as navigating away does; the after-test cleanup then skips it. */
export async function unmountAdminRoot(): Promise<void> {
	if (rootUnmounted) return;
	rootUnmounted = true;
	await React.act(async (): Promise<void> => {
		root.unmount();
	});
}

/** The frame the island sends, as central reads it. */
const sentFrameSchema = z.strictObject({
	kind: z.literal('callCentral'),
	correlationId: z.string(),
	request: z.strictObject({
		call: z.string(),
		envelope: z.strictObject({ target: z.string(), body: z.record(z.string(), z.unknown()) }),
	}),
});

export interface SentCall {
	/** Which link carried it, counted from 1 in the order the island opened them. */
	readonly link: number;
	readonly call: string;
	readonly body: Readonly<Record<string, unknown>>;
}

export type ScriptedReply =
	| { readonly kind: 'answer'; readonly body: unknown }
	| { readonly kind: 'refuse'; readonly reason: unknown }
	| { readonly kind: 'close'; readonly code: number };

/** Central's answer to a person without Portal approvals. */
export function noPortalApprovals(sent: SentCall): ScriptedReply {
	return {
		kind: 'answer',
		body:
			sent.body['operation'] === 'listMcpToolApprovals'
				? { result: 'approvals', approvals: [], next: null }
				: { result: 'refused', reason: { kind: 'notFound' } },
	};
}

export interface ScriptedCentral {
	readonly ports: OrganizationAdminPorts;
	readonly sent: readonly SentCall[];
	readonly linksOpened: () => number;
	readonly linksClosed: readonly number[];
	readonly verified: readonly SecondFactorCode[];
	readonly reloads: () => number;
}

/**
 * Central behind a scripted person link: each sent call is answered by `reply`, in order, on the
 * link that carried it. IDs count up as UUIDv7s, so a fresh operation ID is predictable.
 */
export function scriptedCentral(props: {
	readonly reply: (call: SentCall) => ScriptedReply;
	readonly linkOpens?: boolean;
	readonly factorAccepted?: boolean;
	readonly verifySecondFactor?: (factor: SecondFactorCode) => Promise<boolean>;
	readonly confirmPasskey?: () => Promise<boolean>;
	readonly loadViewerPersonId?: OrganizationAdminPorts['loadViewerPersonId'];
	/** Central's replies wait for this, so a test can look at the page mid-load. */
	readonly repliesHeld?: Promise<void>;
	/** Holds a specific sent call's reply so a test can observe in-flight overlap ordering. */
	readonly holdReply?: (call: SentCall) => Promise<void> | undefined;
}): ScriptedCentral {
	const sent: SentCall[] = [];
	const linksClosed: number[] = [];
	const verified: SecondFactorCode[] = [];
	let linksOpened = 0;
	let reloads = 0;
	let nextIdNumber = 0x100;
	const ports: OrganizationAdminPorts = {
		openPersonLink: async (requested): Promise<PersonLinkConnection> => {
			if (requested !== organizationId) throw new Error(`Link opened for ${requested}`);
			if (props.linkOpens === false) return { kind: 'not-opened' };
			linksOpened += 1;
			const link = linksOpened;
			let open = true;
			const replies: { readonly call: SentCall; readonly event: PersonLinkSocketEvent }[] = [];
			return {
				kind: 'open',
				isOpen: (): boolean => open,
				close: (): void => {
					open = false;
					linksClosed.push(link);
				},
				socket: {
					send: (text: string): void => {
						const frame = sentFrameSchema.parse(JSON.parse(text));
						const call: SentCall = {
							link,
							call: frame.request.call,
							body: frame.request.envelope.body,
						};
						sent.push(call);
						const reply = props.reply(call);
						if (reply.kind === 'close') {
							open = false;
							replies.push({ call, event: { kind: 'closed', code: reply.code } });
							return;
						}
						replies.push({
							call,
							event: {
								kind: 'text',
								text: JSON.stringify({
									kind: 'centralCallReply',
									correlationId: frame.correlationId,
									result:
										reply.kind === 'answer'
											? {
													kind: 'answered',
													reply: {
														call: frame.request.call,
														envelope: { target: frame.request.envelope.target, body: reply.body },
													},
												}
											: { kind: 'refused', reason: reply.reason },
								}),
							},
						});
					},
					next: async (): Promise<PersonLinkSocketEvent> => {
						await props.repliesHeld;
						const next = replies.shift();
						if (next === undefined) return { kind: 'closed', code: 1006 };
						await props.holdReply?.(next.call);
						return next.event;
					},
				},
			};
		},
		nextId: (): string => {
			nextIdNumber += 1;
			return `019a3dce-2000-7000-8000-${nextIdNumber.toString(16).padStart(12, '0')}`;
		},
		verifySecondFactor: async (factor: SecondFactorCode): Promise<boolean> => {
			verified.push(factor);
			if (props.verifySecondFactor !== undefined) return props.verifySecondFactor(factor);
			return props.factorAccepted ?? true;
		},
		reload: (): void => {
			reloads += 1;
		},
		...(props.confirmPasskey === undefined ? {} : { confirmPasskey: props.confirmPasskey }),
		...(props.loadViewerPersonId === undefined
			? {}
			: { loadViewerPersonId: props.loadViewerPersonId }),
	};
	return {
		ports,
		sent,
		linksOpened: (): number => linksOpened,
		linksClosed,
		verified,
		reloads: (): number => reloads,
	};
}

export const noRecords = { result: 'records', records: [], next: null } as const;
const noWorkspaces = { workspaces: [], next: null } as const;
export function emptyWorkspaceHarnessReply(sent: SentCall): ScriptedReply | undefined {
	if (sent.call === 'readWorkspaceHarnessUsage')
		return { kind: 'answer', body: { result: 'page', snapshots: [], next: null } };
	if (sent.call === 'workspaceExtensions' && sent.body.operation === 'readBundle')
		return { kind: 'answer', body: { result: 'refused', reason: { kind: 'bundleNotFound' } } };
	if (sent.call === 'workspaceExtensions' && sent.body.operation === 'listProjections')
		return { kind: 'answer', body: { result: 'projections', projections: [], next: null } };
	return undefined;
}
export function overviewDefaultReply(sent: SentCall): ScriptedReply {
	const harnessReply = emptyWorkspaceHarnessReply(sent);
	if (harnessReply) return harnessReply;
	return {
		kind: 'answer',
		body: sent.call === 'listOrganizationWorkspaces' ? noWorkspaces : noRecords,
	};
}
/** One `OrganizationWorkspace`, as a create or a lookup answers it. */
export function workspace(workspaceId: string, name: string): unknown {
	return { workspaceId, name, description: '', state: 'active' };
}
/**
 * One `ListOrganizationWorkspaces` entry: the workspace and the caller's own membership of it. A
 * manager by default, so a listed workspace stays visible to a caller who is not an Org Owner.
 */
export function workspaceEntry(
	workspaceId: string,
	name: string,
	callerMembership: CallerWorkspaceMembership = 'activeManager',
): unknown {
	return { workspace: workspace(workspaceId, name), callerMembership };
}
export const secondFactorRequired = {
	result: 'refused',
	reason: { kind: 'secondFactorRequired', withinSeconds: 300 },
} as const;

export async function render(
	central: ScriptedCentral,
	showPeopleLink = false,
	options: {
		/** Ports added to central's own, for example migration 0028's workspace membership ports. */
		readonly ports?: Partial<OrganizationAdminPorts>;
		readonly machines?: OrganizationAdminProps['machines'];
		readonly viewerPersonId?: string;
		readonly canJoinWorkspacesAsOwner?: boolean;
		readonly addMemberCandidates?: OrganizationAdminProps['addMemberCandidates'];
		readonly onWorkspacesChanged?: OrganizationAdminProps['onWorkspacesChanged'];
	} = {},
): Promise<void> {
	await React.act(async (): Promise<void> => {
		root.render(
			React.createElement(OrganizationAdmin, {
				organizationId,
				organizationName: 'research',
				operationId: firstOperationId,
				showPeopleLink,
				ports: { ...central.ports, ...options.ports },
				machines: options.machines,
				...(options.viewerPersonId === undefined ? {} : { viewerPersonId: options.viewerPersonId }),
				...(options.canJoinWorkspacesAsOwner === undefined
					? {}
					: { canJoinWorkspacesAsOwner: options.canJoinWorkspacesAsOwner }),
				...(options.addMemberCandidates === undefined
					? {}
					: { addMemberCandidates: options.addMemberCandidates }),
				...(options.onWorkspacesChanged === undefined
					? {}
					: { onWorkspacesChanged: options.onWorkspacesChanged }),
			}),
		);
	});
}

/** Lets the island's chained replies run, one act-wrapped microtask turn at a time. */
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

export function status(): string {
	return document.getElementById('status')?.textContent ?? '';
}
export function listed(id: string): string[] {
	if (id === 'workspaces') {
		return Array.from(document.querySelectorAll('#workspaces tr[data-workspace-row]'), (row) => {
			const cells = row.querySelectorAll('td');
			const name = cells[0]?.textContent?.trim() ?? '';
			const workspaceId = cells[2]?.querySelector('code')?.textContent?.trim() ?? '';
			const state = cells[3]?.textContent?.trim() ?? '';
			return `${name} (${state})${workspaceId}`;
		});
	}
	if (id === 'change-records') {
		return Array.from(
			document.querySelectorAll('#change-records tr[data-change-record-row]'),
			(row) => row.getAttribute('data-change-record-line') ?? '',
		);
	}
	return Array.from(document.querySelectorAll(`#${id} li`), (entry) => entry.textContent ?? '');
}
export function element<TElement extends Element>(
	selector: string,
	kind: abstract new () => TElement,
): TElement {
	const found = document.querySelector(selector);
	if (!(found instanceof kind)) throw new Error(`Missing ${selector}`);
	return found;
}
export async function submitManualRevoke(id: string): Promise<void> {
	const input = element('#revoke-enrollment-id', HTMLInputElement);
	const form = element('#revoke-machine', HTMLFormElement);
	await React.act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, id);
		input.dispatchEvent(new Event('input', { bubbles: true }));
	});
	await React.act(async () => {
		form.requestSubmit();
	});
	if (document.querySelector('[role="alertdialog"]')) {
		throw new Error('Form submission bypassed arming');
	}
	if (form.querySelector('button[type="submit"]')) return;
	await armDestructiveButton('Revoke machine', form);
	const armed = element('#revoke-machine [data-sb-confirm-phase="armed"]', HTMLButtonElement);
	if (armed.textContent?.trim() !== 'Confirm revoke') throw new Error('Revoke did not arm');
	await openDialogAndAdvanceGuard(async () => {
		await React.act(async () => armed.click());
	});
}
export async function submitCreate(name: string): Promise<void> {
	if (document.querySelector('#create-workspace') === null) {
		const trigger = Array.from(document.querySelectorAll('button')).find((button) =>
			/new workspace/iu.test(button.textContent ?? ''),
		);
		if (trigger === undefined) throw new Error('Missing New workspace trigger button');
		await React.act(async (): Promise<void> => {
			trigger.click();
		});
	}
	await React.act(async (): Promise<void> => {
		element('#workspace-name', HTMLInputElement).value = name;
		element('#workspace-description', HTMLTextAreaElement).value = 'notes';
		element('#create-workspace', HTMLFormElement).requestSubmit();
	});
}
/** The step-up method each code form is, as its switch link names it. */
const stepUpSwitchMethod = { 'step-up-app': 'app', 'step-up-recovery': 'recovery' } as const;

/**
 * Opens one step-up method by its switch link, as a person does: the form shows one method at a
 * time, a passkey first where one is offered.
 */
export async function openStepUpMethod(form: 'step-up-app' | 'step-up-recovery'): Promise<void> {
	await until(
		'the step-up confirmation is shown',
		() => document.getElementById('step-up') !== null,
	);
	if (document.getElementById(form) !== null) return;
	const method = stepUpSwitchMethod[form];
	// From the passkey, a recovery code is two steps away: first the app code, then recovery.
	if (method === 'recovery' && document.getElementById('step-up-passkey') !== null) {
		await React.act(async (): Promise<void> => {
			element('[data-sb-step-up-switch="app"]', HTMLButtonElement).click();
		});
	}
	await React.act(async (): Promise<void> => {
		element(`[data-sb-step-up-switch="${method}"]`, HTMLButtonElement).click();
	});
	await until(`the ${form} form is shown`, () => document.getElementById(form) !== null);
}

export async function submitStepUp(
	form: 'step-up-app' | 'step-up-recovery',
	code: string,
): Promise<void> {
	await openStepUpMethod(form);
	await React.act(async (): Promise<void> => {
		element(`#${form} input[name="code"]`, HTMLInputElement).value = code;
		element(`#${form}`, HTMLFormElement).requestSubmit();
	});
}
export function creates(central: ScriptedCentral): SentCall[] {
	return central.sent.filter((sent) => sent.call === 'createOrganizationWorkspace');
}

const machineId = '019a3dce-2000-7000-8000-0000000000bb';
const workspaceId = '019a3dce-2000-7000-8000-0000000000cc';
const machine = {
	machineId,
	enrollmentId: firstOperationId,
	enrollmentGeneration: 1,
	label: 'Studio',
	state: 'active',
	presence: { kind: 'unknown' },
	allowedWorkspaces: [],
	createdAtMillis: 1,
	updatedAtMillis: 2,
};
const other = {
	...machine,
	label: 'Laptop',
	machineId: '019a3dce-2000-7000-8000-0000000000dd',
	enrollmentId: '019a3dce-2000-7000-8000-0000000000ee',
};
const catalog = { workspaces: [workspaceEntry(workspaceId, 'Design')], next: null };
const first = { machines: [machine], next: machineId };
const second = { machines: [{ ...machine, label: 'Duplicate' }, other], next: null };
export const machineInventoryFixture = {
	machineId,
	workspaceId,
	machine,
	other,
	catalog,
	first,
	second,
};
export function machinesCentral(options: Parameters<typeof scriptedCentral>[0]): ScriptedCentral {
	return scriptedCentral({
		...options,
		reply: (request) =>
			request.call === 'listMachineHarnessSnapshots'
				? { kind: 'answer', body: { result: 'page', snapshots: [], next: null } }
				: options.reply(request),
	});
}

export async function signedDevicePrompt(userCode: string): Promise<{
	readonly handoffKey: MachineHandoffPublicKeyWire;
	readonly challenge: Extract<OnboardingChallengeWire, { kind: 'signedDeviceCode' }>;
}> {
	const { ml_dsa65 } = await import('@noble/post-quantum/ml-dsa.js');
	const { buildDeviceCodeTranscriptV2, deriveMachineSigningKid } =
		await import('./pq-handoff-crypto');
	const signing = ml_dsa65.keygen();
	const kid = await deriveMachineSigningKid(signing.publicKey, crypto.subtle);
	const prompt = {
		kind: 'signedDeviceCode',
		machineId,
		harness: 'codex',
		kid,
		ceremonyId: firstOperationId,
		expiresAtMs: 4_000_000_000_000,
		verificationUri: 'https://example.invalid/device',
		userCode,
	} as const;
	const signature = ml_dsa65.sign(buildDeviceCodeTranscriptV2(prompt), signing.secretKey);
	return {
		handoffKey: {
			kid,
			enrollmentId: firstOperationId,
			mlDsa65PublicKeyB64: btoa(String.fromCharCode(...signing.publicKey)),
		},
		challenge: { ...prompt, mlDsa65SignatureB64: btoa(String.fromCharCode(...signature)) },
	};
}

function harnessSnapshot(handoffKey: MachineHandoffPublicKeyWire): unknown {
	return {
		machineId,
		enrollmentId: firstOperationId,
		routerRunId: organizationId,
		harness: 'codex',
		snapshotRevision: '1',
		observedAtMs: 1,
		handoffKey,
		profiles: [],
		exhaustion: {
			exhaustionEpisodeStateTag: 'available',
			earliestResetAtMs: null,
			timeUntilEarliestResetMs: null,
			usableCount: 0,
			blockedCount: 0,
			blockedWithCreditsCount: 0,
			reasons: [],
		},
	};
}
export function onboardingCentral(
	readKey: () => 'offline' | MachineHandoffPublicKeyWire | null = () => ({
		kid: 'mldsa65-sha512-' + 'a'.repeat(32),
		enrollmentId: firstOperationId,
		mlDsa65PublicKeyB64: btoa('A'.repeat(1952)),
	}),
	challenge: OnboardingChallengeWire | null = null,
): ScriptedCentral {
	return scriptedCentral({
		reply: ({ call, body }) => {
			if (call === 'listOrganizationMachines') return { kind: 'answer', body: first };
			if (call === 'listOrganizationWorkspaces') return { kind: 'answer', body: catalog };
			if (call === 'listMachineHarnessSnapshots') {
				const key = readKey();
				if (key === 'offline') return { kind: 'refuse', reason: { kind: 'centralFault' } };
				return {
					kind: 'answer',
					body: { result: 'page', next: null, snapshots: key ? [harnessSnapshot(key)] : [] },
				};
			}
			if (call !== 'machineOnboarding') throw new Error('Unexpected frame');
			return {
				kind: 'answer',
				body: {
					result: 'status',
					ceremonyId: firstOperationId,
					state:
						body.operation === 'cancel'
							? 'cancelled'
							: challenge
								? 'challengeReady'
								: 'pendingChallenge',
					challenge: body.operation === 'cancel' ? null : challenge,
					expiresAtMs: 4_000_000_000_000,
					lastErrorCode: null,
				},
			};
		},
	});
}
