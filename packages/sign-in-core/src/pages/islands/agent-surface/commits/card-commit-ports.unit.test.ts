import {
	createWorkspaceDeclaration,
	removePasskeyDeclaration,
	type CardDeclaration,
	type PasskeyListItem,
} from '@agent-collaboration/switchboard-auth-ui';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
	scriptedBoardCentral,
	type BoardCentralScript,
	type SentBoardFrame,
} from '#sign-in-core/pages/islands/board-central-test-harness';
import {
	createOrganizationAdminLink,
	type PersonLinkCallPorts,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

import {
	runDeclaredCardCommit,
	settleUnconfirmedCardCommit,
	type CardCommitAttempt,
	type CardCommitPort,
	type CardValues,
	type CommitOutcome,
} from './card-commit-ports';
import {
	commitOutcomeOfCreateWorkspace,
	createWorkspaceCommitPort,
} from './create-workspace-commit-port';
import { createRemovePasskeyCommitPort, securityPagePath } from './remove-passkey-commit-port';

z.config({ jitless: true });

const organizationId = organizationIdSchema.parse('019a3dce-6000-7000-8000-0000000000a1');
const workspaceValues: CardValues = { name: 'Research', description: 'Lab notebooks' };

function createsSent(sent: readonly SentBoardFrame[]): readonly SentBoardFrame[] {
	return sent.filter((frame) => frame.request.call === 'createOrganizationWorkspace');
}

function createPortOver(
	ports: PersonLinkCallPorts,
	confirmSecondFactor: () => Promise<boolean> = async (): Promise<boolean> => false,
): CardCommitPort {
	return createWorkspaceCommitPort({
		link: createOrganizationAdminLink({ organizationId, ports }),
		confirmSecondFactor,
		currentValues: () => workspaceValues,
	});
}

describe('runDeclaredCardCommit: a press, a saved attempt, then the real mutation (R9, D30)', () => {
	it('saves the attempt before the port runs and passes the saved attempt id as the operation id', async () => {
		// Arrange: the save is held, so a commit that does not wait for it would run early.
		const events: string[] = [];
		const saveGate = Promise.withResolvers<void>();
		const port: CardCommitPort = {
			run: async (_values, attemptId): Promise<CommitOutcome> => {
				events.push(`run ${attemptId}`);
				return { kind: 'committed' };
			},
			settle: async (): Promise<CommitOutcome> => ({ kind: 'unconfirmed' }),
		};

		// Act
		const commitPromise = runDeclaredCardCommit({
			declaration: createWorkspaceDeclaration,
			actionId: 'create',
			values: workspaceValues,
			reusableAttempt: null,
			nextAttemptId: () => '019a3dce-6000-7000-8000-0000000000f1',
			saveCommitAttempt: async (attempt): Promise<void> => {
				events.push(`save ${attempt.actionId} ${attempt.attemptId}`);
				await saveGate.promise;
			},
			port,
		});
		await Promise.resolve();
		await Promise.resolve();

		// Assert: while the save is held, the port has not run.
		expect(events).toEqual(['save create 019a3dce-6000-7000-8000-0000000000f1']);

		// Act: the save completes.
		saveGate.resolve();
		const result = await commitPromise;

		// Assert
		expect(events).toEqual([
			'save create 019a3dce-6000-7000-8000-0000000000f1',
			'run 019a3dce-6000-7000-8000-0000000000f1',
		]);
		expect(result).toEqual({
			kind: 'ran',
			attempt: { actionId: 'create', attemptId: '019a3dce-6000-7000-8000-0000000000f1' },
			outcome: { kind: 'committed' },
		});
	});

	it('sends nothing when the attempt cannot be saved first', async () => {
		// Arrange
		let runs = 0;
		const port: CardCommitPort = {
			run: async (): Promise<CommitOutcome> => {
				runs += 1;
				return { kind: 'committed' };
			},
			settle: async (): Promise<CommitOutcome> => ({ kind: 'unconfirmed' }),
		};

		// Act
		const result = await runDeclaredCardCommit({
			declaration: createWorkspaceDeclaration,
			actionId: 'create',
			values: workspaceValues,
			reusableAttempt: null,
			nextAttemptId: () => '019a3dce-6000-7000-8000-0000000000f2',
			saveCommitAttempt: async (): Promise<void> => {
				throw new Error('storage denied');
			},
			port,
		});

		// Assert
		expect(result).toEqual({ kind: 'not-run', refusal: { kind: 'attempt-not-saved' } });
		expect(runs).toBe(0);
	});

	it.each([
		{
			label: 'an undeclared action',
			actionId: 'delete',
			values: workspaceValues,
			refusal: { kind: 'unknown-action', actionId: 'delete' },
		},
		{
			label: 'a 121-character name',
			actionId: 'create',
			values: { name: 'n'.repeat(121), description: '' },
			refusal: { kind: 'invalid-value', fieldId: 'name', label: 'Workspace name' },
		},
		{
			label: 'a blank name',
			actionId: 'create',
			values: { name: '   ', description: '' },
			refusal: { kind: 'invalid-value', fieldId: 'name', label: 'Workspace name' },
		},
	])('neither saves nor runs for $label', async ({ actionId, values, refusal }) => {
		// Arrange
		const events: string[] = [];
		const port: CardCommitPort = {
			run: async (): Promise<CommitOutcome> => {
				events.push('run');
				return { kind: 'committed' };
			},
			settle: async (): Promise<CommitOutcome> => ({ kind: 'unconfirmed' }),
		};

		// Act
		const result = await runDeclaredCardCommit({
			declaration: createWorkspaceDeclaration,
			actionId,
			values,
			reusableAttempt: null,
			nextAttemptId: () => '019a3dce-6000-7000-8000-0000000000f3',
			saveCommitAttempt: async (): Promise<void> => {
				events.push('save');
			},
			port,
		});

		// Assert
		expect(result).toEqual({ kind: 'not-run', refusal });
		expect(events).toEqual([]);
	});

	it('refuses a declared view action without saving or running, because only commit actions commit', async () => {
		// Arrange
		const previewableDeclaration: CardDeclaration = {
			cardKind: 'testOnlyPreview',
			title: 'Test preview',
			description: 'Shows a test-only preview and can save it.',
			fields: [
				{ fieldId: 'title', label: 'Title', valueSchema: z.string().max(40), secret: false },
			],
			actions: [
				{ actionId: 'preview', label: 'Preview', effect: 'view', destructive: false },
				{ actionId: 'save', label: 'Save', effect: 'commit', destructive: false },
			],
		};
		const events: string[] = [];
		const port: CardCommitPort = {
			run: async (): Promise<CommitOutcome> => {
				events.push('run');
				return { kind: 'committed' };
			},
			settle: async (): Promise<CommitOutcome> => ({ kind: 'unconfirmed' }),
		};

		// Act
		const result = await runDeclaredCardCommit({
			declaration: previewableDeclaration,
			actionId: 'preview',
			values: { title: 'Draft' },
			reusableAttempt: null,
			nextAttemptId: () => '019a3dce-6000-7000-8000-0000000000f4',
			saveCommitAttempt: async (): Promise<void> => {
				events.push('save');
			},
			port,
		});

		// Assert
		expect(result).toEqual({
			kind: 'not-run',
			refusal: { kind: 'not-a-commit-action', actionId: 'preview' },
		});
		expect(events).toEqual([]);
	});

	it('repeats an attempt that may be repeated with its own id, and draws a new id for another action', async () => {
		// Arrange
		const attemptIds: string[] = [];
		const port: CardCommitPort = {
			run: async (_values, attemptId): Promise<CommitOutcome> => {
				attemptIds.push(attemptId);
				return { kind: 'unconfirmed' };
			},
			settle: async (): Promise<CommitOutcome> => ({ kind: 'unconfirmed' }),
		};
		const reusableAttempt: CardCommitAttempt = {
			actionId: 'create',
			attemptId: '019a3dce-6000-7000-8000-0000000000e1',
		};
		const commit = (actionId: string): ReturnType<typeof runDeclaredCardCommit> =>
			runDeclaredCardCommit({
				declaration: removePasskeyDeclaration,
				actionId,
				values: { passkeyId: 'pk-1' },
				reusableAttempt,
				nextAttemptId: () => '019a3dce-6000-7000-8000-0000000000e2',
				saveCommitAttempt: async (): Promise<void> => {},
				port,
			});

		// Act
		await runDeclaredCardCommit({
			declaration: createWorkspaceDeclaration,
			actionId: 'create',
			values: workspaceValues,
			reusableAttempt,
			nextAttemptId: () => '019a3dce-6000-7000-8000-0000000000e9',
			saveCommitAttempt: async (): Promise<void> => {},
			port,
		});
		await commit('remove');

		// Assert
		expect(attemptIds).toEqual([
			'019a3dce-6000-7000-8000-0000000000e1',
			'019a3dce-6000-7000-8000-0000000000e2',
		]);
	});
});

const nameInUse = { result: 'refused', reason: { kind: 'nameInUse' } } as const;

describe('createWorkspace commit port: the Workspaces create call, outcome by outcome (R9, R19)', () => {
	it('leaves a centralFault attempt open for settlement and rejects a permission refusal', () => {
		expect(commitOutcomeOfCreateWorkspace({ kind: 'refused', reason: 'centralFault' })).toEqual({
			kind: 'unconfirmed',
		});
		expect(commitOutcomeOfCreateWorkspace({ kind: 'refused', reason: 'notPermitted' })).toEqual({
			kind: 'rejected',
			message: 'Switchboard couldn’t create this workspace.',
			nextAttemptNeedsNewId: false,
		});
	});

	const scripts: readonly {
		readonly server: string;
		readonly answer: (frame: SentBoardFrame) => unknown;
		readonly expected: CommitOutcome;
	}[] = [
		{
			server: 'created',
			answer: (frame) => ({
				result: 'created',
				workspace: {
					workspaceId: frame.request.envelope.body['operationId'],
					name: 'Research',
					description: 'Lab notebooks',
					state: 'active',
				},
			}),
			expected: { kind: 'committed' },
		},
		{
			server: 'name-in-use',
			answer: (frame) =>
				frame.request.call === 'lookupOrganizationWorkspace' ? { result: 'absent' } : nameInUse,
			expected: {
				kind: 'rejected',
				message: 'A workspace with that name already exists.',
				nextAttemptNeedsNewId: true,
			},
		},
		{
			server: 'name-in-use-unconfirmed',
			answer: (frame) =>
				frame.request.call === 'lookupOrganizationWorkspace' ? 'close' : nameInUse,
			expected: { kind: 'unconfirmed' },
		},
		{
			server: 'conflict',
			answer: () => ({ result: 'refused', reason: { kind: 'conflict' } }),
			expected: {
				kind: 'rejected',
				message: 'Another workspace changed. Try again.',
				nextAttemptNeedsNewId: true,
			},
		},
		{
			server: 'refused',
			answer: () => ({ result: 'refused', reason: { kind: 'notPermitted' } }),
			expected: {
				kind: 'rejected',
				message: 'Switchboard couldn’t create this workspace.',
				nextAttemptNeedsNewId: false,
			},
		},
		{
			server: 'not-confirmed',
			answer: () => ({
				result: 'refused',
				reason: { kind: 'secondFactorRequired', withinSeconds: 300 },
			}),
			expected: { kind: 'unconfirmed' },
		},
		{ server: 'unavailable', answer: () => 'close', expected: { kind: 'unconfirmed' } },
	];

	it.each(scripts)('reports $server as $expected.kind', async ({ answer, expected }) => {
		// Arrange
		const central = scriptedBoardCentral({ organizationId, script: answer });
		const attemptId = central.ports.nextId();

		// Act
		const outcome = await createPortOver(central.ports).run(workspaceValues, attemptId);

		// Assert
		expect(outcome).toEqual(expected);
		const [create] = createsSent(central.sent);
		expect(create?.request.envelope.body).toEqual({
			operationId: attemptId,
			name: 'Research',
			description: 'Lab notebooks',
		});
	});

	it('settles a create whose answer was lost, after a page load, as created without a second workspace', async () => {
		// Arrange: central keeps workspaces by name and answers like the real one; the first
		// create lands, but its answer never comes back.
		const workspacesByName = new Map<string, string>();
		let createsSeen = 0;
		const script: BoardCentralScript = (frame) => {
			const body = frame.request.envelope.body;
			if (frame.request.call === 'lookupOrganizationWorkspace') {
				const found = [...workspacesByName].find(([, id]) => id === body['workspaceId']);
				return found === undefined
					? { result: 'absent' }
					: {
							result: 'found',
							workspace: {
								workspaceId: found[1],
								name: found[0],
								description: '',
								state: 'active',
							},
						};
			}
			createsSeen += 1;
			const name = String(body['name']);
			if (workspacesByName.has(name)) return nameInUse;
			workspacesByName.set(name, String(body['operationId']));
			if (createsSeen === 1) return 'close';
			return {
				result: 'created',
				workspace: { workspaceId: body['operationId'], name, description: '', state: 'active' },
			};
		};
		const central = scriptedBoardCentral({ organizationId, script });
		const saved: CardCommitAttempt[] = [];
		const pressed = await runDeclaredCardCommit({
			declaration: createWorkspaceDeclaration,
			actionId: 'create',
			values: workspaceValues,
			reusableAttempt: null,
			nextAttemptId: central.ports.nextId,
			saveCommitAttempt: async (attempt): Promise<void> => {
				saved.push(attempt);
			},
			port: createPortOver(central.ports),
		});
		const [attempt] = saved;
		if (attempt === undefined) throw new Error('The attempt was never saved');

		// Act: the next page builds its own link and port and settles the saved attempt.
		const settled = await settleUnconfirmedCardCommit({
			attempt,
			port: createPortOver(central.ports),
		});

		// Assert
		expect(pressed).toEqual({ kind: 'ran', attempt, outcome: { kind: 'unconfirmed' } });
		expect(settled).toEqual({ kind: 'committed' });
		expect(workspacesByName.size).toBe(1);
		expect(
			createsSent(central.sent).map((frame) => frame.request.envelope.body['operationId']),
		).toEqual([attempt.attemptId, attempt.attemptId]);
	});
});

/** The person's passkeys behind the Security page's ports, with removals that can be held back. */
function passkeyStore(initial: readonly string[]): {
	readonly ids: Set<string>;
	readonly removals: string[];
	/** Settles once the server has received a removal. */
	readonly removalReceived: Promise<void>;
	readonly holdRemovals: (barrier: Promise<void>) => void;
	readonly ports: {
		readonly list: () => Promise<readonly PasskeyListItem[]>;
		readonly remove: (passkeyId: string) => Promise<boolean>;
	};
} {
	const ids = new Set(initial);
	const removals: string[] = [];
	const received = Promise.withResolvers<void>();
	let barrier: Promise<void> = Promise.resolve();
	return {
		ids,
		removals,
		removalReceived: received.promise,
		holdRemovals: (held): void => {
			barrier = held;
		},
		ports: {
			list: async (): Promise<readonly PasskeyListItem[]> =>
				[...ids].map((id) => ({ id, name: 'Passkey', created: '', lastUsed: '' })),
			remove: async (passkeyId): Promise<boolean> => {
				removals.push(passkeyId);
				received.resolve();
				await barrier;
				return ids.delete(passkeyId);
			},
		},
	};
}

describe('removePasskey commit port: Security only, settled by the passkey list (R9, R19, V5)', () => {
	it('hands the card to Security from any other page and removes nothing', async () => {
		// Arrange
		const store = passkeyStore(['pk-1']);
		const port = createRemovePasskeyCommitPort({
			currentPath: '/organizations/approvals',
			passkeyPorts: store.ports,
			currentValues: () => ({ passkeyId: 'pk-1' }),
		});

		// Act
		const pressed = await port.run({ passkeyId: 'pk-1' }, '019a3dce-6000-7000-8000-0000000000d1');
		const settled = await port.settle('019a3dce-6000-7000-8000-0000000000d1');

		// Assert
		expect(pressed).toEqual({ kind: 'needs-page', page: 'security' });
		expect(settled).toEqual({ kind: 'needs-page', page: 'security' });
		expect(store.removals).toEqual([]);
		expect([...store.ids]).toEqual(['pk-1']);
	});

	it.each([
		{ removed: true, expected: { kind: 'committed' } },
		{
			removed: 'step-up-required',
			expected: {
				kind: 'rejected',
				message: 'Confirm it’s you in Security, then select Remove passkey again.',
				nextAttemptNeedsNewId: false,
			},
		},
		{
			removed: false,
			expected: {
				kind: 'rejected',
				message: 'Try again or cancel.',
				nextAttemptNeedsNewId: false,
			},
		},
		{ removed: 'throws', expected: { kind: 'unconfirmed' } },
	] as const)(
		'reports a removal answered $removed on Security as $expected.kind',
		async ({ removed, expected }) => {
			// Arrange
			const port = createRemovePasskeyCommitPort({
				currentPath: securityPagePath,
				passkeyPorts: {
					list: async (): Promise<readonly PasskeyListItem[]> => [],
					remove: async (): Promise<boolean | 'step-up-required'> => {
						if (removed === 'throws') throw new Error('network');
						return removed;
					},
				},
				currentValues: () => ({ passkeyId: 'pk-1' }),
			});

			// Act
			const outcome = await port.run({ passkeyId: 'pk-1' }, '019a3dce-6000-7000-8000-0000000000d2');

			// Assert
			expect(outcome).toEqual(expected);
		},
	);

	it('keeps a reload during a held removal unconfirmed while the passkey is listed, then Check again finds it gone and commits', async () => {
		// Arrange: Remove is pressed on Security and the server's removal is held back.
		const store = passkeyStore(['pk-1', 'pk-2']);
		const held = Promise.withResolvers<void>();
		store.holdRemovals(held.promise);
		const saved: CardCommitAttempt[] = [];
		const firstPage = createRemovePasskeyCommitPort({
			currentPath: securityPagePath,
			passkeyPorts: store.ports,
			currentValues: () => ({ passkeyId: 'pk-1' }),
		});
		const pressed = runDeclaredCardCommit({
			declaration: removePasskeyDeclaration,
			actionId: 'remove',
			values: { passkeyId: 'pk-1' },
			reusableAttempt: null,
			nextAttemptId: () => '019a3dce-6000-7000-8000-0000000000d3',
			saveCommitAttempt: async (attempt): Promise<void> => {
				saved.push(attempt);
			},
			port: firstPage,
		});
		await store.removalReceived;
		const [attempt] = saved;
		if (attempt === undefined) throw new Error('The attempt was never saved before removal');

		// Act: the page reloads; the next page settles while the removal is still held.
		const nextPage = createRemovePasskeyCommitPort({
			currentPath: securityPagePath,
			passkeyPorts: store.ports,
			currentValues: () => ({ passkeyId: 'pk-1' }),
		});
		const whileHeld = await settleUnconfirmedCardCommit({ attempt, port: nextPage });

		// Assert: still listed, so it stays unconfirmed (a listed passkey does not prove failure).
		expect(whileHeld).toEqual({ kind: 'unconfirmed' });
		expect([...store.ids]).toEqual(['pk-1', 'pk-2']);

		// Act: the held removal completes; the person presses Check again.
		held.resolve();
		await pressed;
		const checkedAgain = await settleUnconfirmedCardCommit({ attempt, port: nextPage });

		// Assert
		expect(checkedAgain).toEqual({ kind: 'committed' });
		expect(store.removals).toEqual(['pk-1']);
		expect([...store.ids]).toEqual(['pk-2']);
	});

	it('stays unconfirmed when the passkey list cannot be read', async () => {
		// Arrange
		const port = createRemovePasskeyCommitPort({
			currentPath: securityPagePath,
			passkeyPorts: {
				list: async (): Promise<readonly PasskeyListItem[]> => {
					throw new Error('Passkeys unavailable.');
				},
				remove: async (): Promise<boolean> => true,
			},
			currentValues: () => ({ passkeyId: 'pk-1' }),
		});

		// Act
		const settled = await port.settle('019a3dce-6000-7000-8000-0000000000d4');

		// Assert
		expect(settled).toEqual({ kind: 'unconfirmed' });
	});
});
