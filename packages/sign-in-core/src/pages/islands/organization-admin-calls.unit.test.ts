import { expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
	createOrganizationAdminLink,
	loadOrganizationAdminOverview,
	maxWorkspaceDirectoryPages,
	listWorkspacesDirectory,
	readWorkspacesPage,
	type PersonLinkConnection,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import { browserCodecs } from '#sign-in-core/person-link/browser-person-link-codecs';
import {
	personLinkReconnectCloseCode,
	type PersonLinkSocketEvent,
} from '#sign-in-core/person-link/person-link-calls';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

import {
	scriptedCentral as scriptedCalls,
	organizationId as scriptedOrganizationId,
	workspaceEntry,
} from './organization-admin-test-harness';

const organizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1');
const workspaceIds = [
	'019a3dce-2000-7000-8000-0000000000b1',
	'019a3dce-2000-7000-8000-0000000000b2',
	'019a3dce-2000-7000-8000-0000000000b3',
];
const sentFrameSchema = z.object({
	correlationId: z.string(),
	request: z.object({
		call: z.string(),
		envelope: z.object({ body: z.record(z.string(), z.unknown()) }),
	}),
});

/** What central does with a workspace listing page: close the link 4104, or refuse the call itself. */
type ListingScript = 'close-4104' | 'refuse-authority-lapsed' | 'paginated';

/**
 * Central over scripted links: answers change records (or refuses them `notPermitted`, as for an
 * Org Member without `organization:readAudit`), then answers `listOrganizationWorkspaces`
 * according to `listing`. Every link opened (each one a mint) and every list call sent are counted.
 */
function scriptedCentral(
	listing: ListingScript,
	changeRecords: 'answered' | 'not-permitted' = 'answered',
): {
	readonly opened: () => number;
	readonly listings: () => number;
	readonly openPersonLink: () => Promise<PersonLinkConnection>;
} {
	let opened = 0;
	let listings = 0;
	return {
		opened: () => opened,
		listings: () => listings,
		openPersonLink: async (): Promise<PersonLinkConnection> => {
			opened += 1;
			let open = true;
			const replies: PersonLinkSocketEvent[] = [];
			return {
				kind: 'open',
				isOpen: () => open,
				close: (): void => {
					open = false;
				},
				socket: {
					send: (text: string): void => {
						const frame = sentFrameSchema.parse(JSON.parse(text));
						if (frame.request.call === 'readOrganizationChangeRecords') {
							replies.push(
								answered(
									frame.correlationId,
									frame.request.call,
									changeRecords === 'answered'
										? recordsAnswer()
										: { result: 'refused', reason: { kind: 'notPermitted' } },
								),
							);
							return;
						}
						if (frame.request.call !== 'listOrganizationWorkspaces')
							throw new Error(`Unexpected call ${frame.request.call}`);
						listings += 1;
						if (listing === 'paginated') {
							const after = frame.request.envelope.body['after'];
							if (after === null) {
								replies.push(
									answered(frame.correlationId, frame.request.call, {
										workspaces: [
											{
												workspace: {
													workspaceId: workspaceIds[0],
													name: 'alpha',
													description: '',
													state: 'active',
												},
												callerMembership: 'activeManager',
											},
											{
												workspace: {
													workspaceId: workspaceIds[1],
													name: 'beta',
													description: '',
													state: 'active',
												},
												callerMembership: 'joinPending',
											},
										],
										next: workspaceIds[1],
									}),
								);
								return;
							}
							replies.push(
								answered(frame.correlationId, frame.request.call, {
									workspaces: [
										{
											workspace: {
												workspaceId: workspaceIds[2],
												name: 'older-than-100-audit-records',
												description: '',
												state: 'active',
											},
											callerMembership: 'notMember',
										},
									],
									next: null,
								}),
							);
							return;
						}
						if (listing === 'close-4104') {
							open = false;
							replies.push({ kind: 'closed', code: personLinkReconnectCloseCode });
							return;
						}
						replies.push({
							kind: 'text',
							text: JSON.stringify({
								kind: 'centralCallReply',
								correlationId: frame.correlationId,
								result: { kind: 'refused', reason: { kind: 'authorityLapsed', cause: 'revoked' } },
							}),
						});
					},
					next: async (): Promise<PersonLinkSocketEvent> =>
						replies.shift() ?? { kind: 'closed', code: 1006 },
				},
			};
		},
	};
}

function recordsAnswer(): unknown {
	return {
		result: 'records',
		next: null,
		// Intentionally omits workspaceIds[2] to prove workspaces never vanish when older than 100 audit records.
		records: workspaceIds.slice(0, 2).map((targetId, index) => ({
			kind: 'workspaceCreated',
			id: `019a3dce-2000-7000-8000-0000000000c${String(index)}`,
			requestId: `request-${String(index)}`,
			origin: { kind: 'person', personId: 'person', permissionChecked: 'workspace.create' },
			targetId,
			createdAtMillis: 1,
		})),
	};
}

function answered(correlationId: string, call: string, body: unknown): PersonLinkSocketEvent {
	return {
		kind: 'text',
		text: JSON.stringify({
			kind: 'centralCallReply',
			correlationId,
			result: { kind: 'answered', reply: { call, envelope: { target: organizationId, body } } },
		}),
	};
}

function adminLink(
	central: ReturnType<typeof scriptedCentral>,
	onCodecLoadError = vi.fn(),
): {
	readonly link: ReturnType<typeof createOrganizationAdminLink>;
	readonly nextId: () => string;
} {
	let ids = 0x100;
	const nextId = (): string => {
		ids += 1;
		return `019a3dce-2000-7000-8000-000000000${ids.toString(16)}`;
	};
	return {
		nextId,
		link: createOrganizationAdminLink({
			onCodecLoadError,
			organizationId,
			ports: {
				openPersonLink: central.openPersonLink,
				nextId,
			},
		}),
	};
}

it('G1: an Org Member gets page one without draining the directory when audit access is restricted', async (): Promise<void> => {
	// Arrange
	const central = scriptedCentral('paginated', 'not-permitted');
	const { link, nextId } = adminLink(central);

	// Act
	const overview = await loadOrganizationAdminOverview({
		link,
		confirmSecondFactor: async () => false,
		nextId,
	});
	link.close();

	// Assert: the initial read stops at page one and no record was invented.
	expect(overview.kind).toBe('loaded');
	if (overview.kind !== 'loaded') return;
	expect(overview.records).toEqual([]);
	// Not "no records": the caller may not read them.
	expect(overview.auditAccess).toBe('restricted');
	expect(
		overview.workspaceEntries.map((entry) => [entry.workspace.workspaceId, entry.callerMembership]),
	).toEqual([
		[workspaceIds[0], 'activeManager'],
		[workspaceIds[1], 'joinPending'],
	]);
	expect(overview.nextWorkspacesCursor).toBe(workspaceIds[1]);
	expect(overview.workspacesCoveredRange).toEqual({
		afterExclusive: null,
		throughInclusive: workspaceIds[1],
	});
	expect(central.listings()).toBe(1);
	expect(central.opened()).toBe(1);
});

it.each<{ readonly listing: ListingScript; readonly expected: unknown }>([
	{ listing: 'close-4104', expected: { kind: 'unavailable' } },
	{ listing: 'refuse-authority-lapsed', expected: { kind: 'refused', reason: 'authorityLapsed' } },
])(
	'a workspace listing met with $listing stops the overview at the first failure without re-minting',
	async ({ listing, expected }): Promise<void> => {
		// Arrange
		const central = scriptedCentral(listing);
		const report = vi.fn();
		const { link, nextId } = adminLink(central, report);

		// Act
		const overview = await loadOrganizationAdminOverview({
			link,
			confirmSecondFactor: async () => false,
			nextId,
		});
		link.close();

		// Assert: one link for the records and the single failed listing call.
		expect(report).not.toHaveBeenCalled();
		expect(overview).toEqual(expected);
		expect(central.listings()).toBe(1);
		expect(central.opened()).toBe(1);
	},
);

it('G2: explicitly reads the next workspace page, independently of recent audit records', async (): Promise<void> => {
	// Arrange
	const central = scriptedCentral('paginated');
	const { link, nextId } = adminLink(central);

	// Act
	const overview = await loadOrganizationAdminOverview({
		link,
		confirmSecondFactor: async () => false,
		nextId,
	});
	expect(central.listings()).toBe(1);
	if (overview.kind !== 'loaded') throw new Error('Overview unavailable');
	const page = await readWorkspacesPage({
		link,
		nextId,
		confirmSecondFactor: async () => false,
		after: overview.nextWorkspacesCursor,
	});
	if (page.kind !== 'listed') throw new Error('Next page unavailable');
	link.close();

	// Assert
	expect(overview.kind).toBe('loaded');
	if (overview.kind !== 'loaded') return;
	expect(overview.auditAccess).toBe('available');
	expect(overview.records).toHaveLength(2);
	expect(
		[...overview.workspaces, ...page.entries.map((entry) => entry.workspace)].map((entry) => [
			entry.workspaceId,
			entry.name,
		]),
	).toEqual([
		[workspaceIds[0], 'alpha'],
		[workspaceIds[1], 'beta'],
		[workspaceIds[2], 'older-than-100-audit-records'],
	]);
	// Each entry keeps the caller's own membership central listed with it, in the same order.
	expect(
		[...overview.workspaceEntries, ...page.entries].map((entry) => [
			entry.workspace.workspaceId,
			entry.callerMembership,
		]),
	).toEqual([
		[workspaceIds[0], 'activeManager'],
		[workspaceIds[1], 'joinPending'],
		[workspaceIds[2], 'notMember'],
	]);
	expect(central.listings()).toBe(2);
	expect(central.opened()).toBe(1);
});

it('stops and returns unavailable when workspace listing exceeds maxWorkspaceDirectoryPages', async (): Promise<void> => {
	// Arrange: central keeps returning another valid strictly-increasing page forever.
	let listings = 0;
	let open = true;
	const replies: PersonLinkSocketEvent[] = [];
	let ids = 0x200;
	const nextId = (): string => {
		ids += 1;
		return `019a3dce-2000-7000-8000-${ids.toString(16).padStart(12, '0')}`;
	};
	const link = createOrganizationAdminLink({
		organizationId,
		ports: {
			nextId,
			openPersonLink: async (): Promise<PersonLinkConnection> => ({
				kind: 'open',
				isOpen: () => open,
				close: (): void => {
					open = false;
				},
				socket: {
					send: (text: string): void => {
						const frame = sentFrameSchema.parse(JSON.parse(text));
						if (frame.request.call === 'readOrganizationChangeRecords') {
							replies.push(answered(frame.correlationId, frame.request.call, recordsAnswer()));
							return;
						}
						listings += 1;
						const nextWorkspaceId = `019a3dce-2000-7000-8000-${listings.toString(16).padStart(12, '0')}`;
						replies.push(
							answered(frame.correlationId, frame.request.call, {
								workspaces: [
									{
										workspace: {
											workspaceId: nextWorkspaceId,
											name: `ws-${String(listings)}`,
											description: '',
											state: 'active',
										},
										callerMembership: 'activeOperator',
									},
								],
								next: nextWorkspaceId,
							}),
						);
					},
					next: async (): Promise<PersonLinkSocketEvent> =>
						replies.shift() ?? { kind: 'closed', code: 1006 },
				},
			}),
		},
	});

	// Act
	const overview = await listWorkspacesDirectory({
		link,
		confirmSecondFactor: async () => false,
		nextId,
	});
	link.close();

	// Assert
	expect(overview).toEqual({ kind: 'unavailable' });
	expect(listings).toBe(maxWorkspaceDirectoryPages);
});

it('G3: refuses A -> B -> A workspace directory cursors without publishing a prefix', async () => {
	const cursors = [workspaceIds[0], workspaceIds[1], workspaceIds[0]];
	const central = scriptedCalls({
		reply: () => {
			const workspaceId = cursors.shift();
			if (!workspaceId) throw new Error('Read past the cycle');
			return {
				kind: 'answer',
				body: { workspaces: [workspaceEntry(workspaceId, 'Workspace')], next: workspaceId },
			};
		},
	});
	const link = createOrganizationAdminLink({
		organizationId: scriptedOrganizationId,
		ports: central.ports,
	});
	expect(
		await listWorkspacesDirectory({
			link,
			confirmSecondFactor: async () => false,
			nextId: central.ports.nextId,
		}),
	).toEqual({ kind: 'unavailable' });
	expect(central.sent).toHaveLength(3);
	link.close();
});

it('G8: forwards the exact Central refusal to the overview failure observer', async () => {
	const central = scriptedCentral('refuse-authority-lapsed');
	const { link, nextId } = adminLink(central);
	const onFailure = vi.fn();
	expect(
		await readWorkspacesPage({ link, nextId, confirmSecondFactor: async () => false, onFailure }),
	).toEqual({ kind: 'refused', reason: 'authorityLapsed' });
	expect(onFailure).toHaveBeenCalledExactlyOnceWith({
		kind: 'link-refused',
		reason: { kind: 'authorityLapsed', cause: 'revoked' },
	});
	link.close();
});

it('reports a missing workspace codec and reuses the same socket on retry', async () => {
	const central = scriptedCentral('paginated');
	const report = vi.fn();
	const { link, nextId } = adminLink(central, report);
	const failure = new Error('missing chunk');
	const codec = vi
		.spyOn(browserCodecs, 'listOrganizationWorkspaces')
		.mockRejectedValueOnce(failure);
	const load = (): ReturnType<typeof loadOrganizationAdminOverview> =>
		loadOrganizationAdminOverview({ link, nextId, confirmSecondFactor: async () => false });
	try {
		expect(await load()).toEqual({ kind: 'unavailable' });
		expect(report).toHaveBeenCalledExactlyOnceWith('listOrganizationWorkspaces', failure);
		expect((await load()).kind).toBe('loaded');
		expect(central.opened()).toBe(1);
	} finally {
		codec.mockRestore();
		link.close();
	}
});

it.each(['not-opened', 'closed', 'hidden'])(
	'does not report a codec failure for a %s link',
	async (state) => {
		const report = vi.fn();
		let visible = true;
		const central = scriptedCentral('paginated');
		const started = Promise.withResolvers<void>();
		const pending = Promise.withResolvers<never>();
		const codec = vi
			.spyOn(browserCodecs, 'listOrganizationWorkspaces')
			.mockImplementationOnce(() => {
				started.resolve();
				return pending.promise;
			});
		const nextId = vi.fn(() => '019a3dce-2000-7000-8000-000000000101');
		const link = createOrganizationAdminLink({
			organizationId,
			onCodecLoadError: report,
			ports: {
				nextId,
				openPersonLink:
					state === 'not-opened' ? async () => ({ kind: 'not-opened' }) : central.openPersonLink,
				lifecycle: {
					isVisible: () => visible,
					listen: () => () => {},
					after: () => () => {},
					random: () => 0,
				},
			},
		});
		try {
			const result = readWorkspacesPage({ link, nextId, confirmSecondFactor: async () => false });
			if (state !== 'not-opened') {
				await started.promise;
				if (state === 'closed') link.close();
				else visible = false;
				pending.reject(new Error('late rejection'));
			}
			expect((await result).kind).toBe('unavailable');
			expect(report).not.toHaveBeenCalled();
		} finally {
			link.close();
			codec.mockRestore();
		}
	},
);

it('reports a hidden write codec rejection', async () => {
	const report = vi.fn();
	const failure = new Error('missing codec');
	const codec = vi.spyOn(browserCodecs, 'mcpPerson').mockRejectedValueOnce(failure);
	const central = scriptedCentral('paginated');
	const link = createOrganizationAdminLink({
		organizationId,
		onCodecLoadError: report,
		ports: {
			nextId: vi.fn(),
			openPersonLink: central.openPersonLink,
			lifecycle: {
				isVisible: () => false,
				listen: () => () => {},
				after: () => () => {},
				random: () => 0,
			},
		},
	});
	try {
		await link.sendOnce({
			call: 'mcpPerson',
			body: {
				operation: 'decideMcpToolApproval',
				operationId: '019a3dce-2000-7000-8000-000000000101',
				approvalId: '019a3dce-2000-7000-8000-000000000102',
				decision: 'approve',
			},
		});
		expect(report).toHaveBeenCalledExactlyOnceWith('mcpPerson', failure);
	} finally {
		link.close();
		codec.mockRestore();
	}
});
