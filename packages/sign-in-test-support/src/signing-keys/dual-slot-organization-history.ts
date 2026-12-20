import {
	readOrganizationStatementFacts,
	renewOrganizationStampForUse,
	type OrganizationStampFacts,
	type OrganizationStampRenewalProps,
	createSignInStore,
	organization,
	organizationAuthorizationRevisions as revisions,
	signInSigningKeys as keys,
	organizationIdSchema,
	reSignOrganizationsForKeyChange,
} from '@agent-collaboration/sign-in-core';
import { eq, inArray } from 'drizzle-orm';

import type { Journey } from '#sign-in-test-support/signing-keys/dual-slot-history';
import { issued, profileExamples } from '#sign-in-test-support/signing-keys/profile-examples';
function check(value: unknown, message: string): asserts value {
	if (!value) throw new Error('Dual-slot history: ' + message);
}
const id = (ordinal: number): string =>
	'019f0000-0000-7000-8000-' + String(ordinal).padStart(12, '0');
const revisionRow = (
	orgId: string,
	revisionState: 'active' | 'stopped' | 'deleted',
): typeof revisions.$inferInsert => ({
	id: orgId,
	state: revisionState,
	revision: 1,
	permissionPolicyDigest: 'a'.repeat(64),
	nextAttemptAt: 0,
	createdAt: 0,
	updatedAt: 0,
});

export async function reconciliation({ context, platform, signer, kid }: Journey): Promise<string> {
	const db = context.old.openDatabase();
	const store = createSignInStore({
		openDatabase: context.old.openDatabase,
		ownerEmail: 'owner@example.invalid',
		platform,
	});
	const statement = profileExamples[0];
	check(statement?.profile === 'organization-statement', 'statement profile');
	const sent = await signer.signToken(statement);
	check(sent.ok, 'signed statement');
	const org = organizationIdSchema.parse(statement.claims.sub);
	await db.insert(organization).values(
		[org, id(21), id(22), id(23), id(24), id(25)].map((value, index) => ({
			id: value,
			name: value,
			slug: value,
			createdAt: new Date(issued * 1000),
			fleetState: index === 1 || index === 3 ? 'ready' : 'settingUp',
			fleetStampSigningKeyId: index === 0 || index === 2 ? null : index === 1 ? kid : id(18),
		})),
	);
	const claimed = await store.organizationStamps.claimSentStamp({
		organizationId: org,
		statement: sent.token,
		signingKeyId: kid,
	});
	check(claimed.kind === 'available' && claimed.value, 'sent without a reply');
	const [beforeAnswer] = await db.select().from(keys).where(eq(keys.kid, kid));
	check(
		beforeAnswer?.maxStatementExpEpochSeconds === statement.claims.exp,
		'watermark before answer',
	);
	await db
		.insert(revisions)
		.values([revisionRow(id(23), 'stopped'), revisionRow(id(24), 'deleted')]);
	const run = (
		mode: 'recovery' | 'routine-retire',
	): ReturnType<typeof reSignOrganizationsForKeyChange> =>
		reSignOrganizationsForKeyChange(
			{
				...platform,
				organizations: store.organizations,
				stamps: store.organizationStamps,
				revisions: store.revisionDelivery,
				currentSigningKeyId: kid,
				startDeadline: () => ({ signal: new AbortController().signal, cancel: () => undefined }),
				sign: async () => {
					throw new Error('unexpected renewal');
				},
			},
			{ mode },
		);
	const routine = await run('routine-retire');
	check(
		routine.kind === 'unfinished' &&
			routine.organizations.length === 5 &&
			routine.organizations.filter((row) => row.kind === 'terminal-stopped-or-deleted').length ===
				2,
		'routine and terminal gates',
	);
	const recovery = await run('recovery');
	check(
		recovery.kind === 'complete' &&
			recovery.staleSettingUpOrganizationIds.length === 2 &&
			recovery.staleSettingUpOrganizationIds.includes(org),
		'stale setup report',
	);
	await db
		.update(organization)
		.set({ fleetStampSigningKeyId: id(18) })
		.where(eq(organization.id, id(21)));
	check((await run('recovery')).kind === 'unfinished', 'unfinished ready organization');
	return 'reconciliation';
}

export async function checkOrganizationGuards(
	input: Journey & {
		ready: string;
		pending: string;
		readyStamp: string;
		pendingStamp: string;
		lost: string;
		newKid: string;
		finish: (expected?: string) => Promise<void>;
		setTime: (seconds: number) => void;
	},
): Promise<void> {
	const {
		context,
		platform,
		custody,
		kid,
		ready,
		pending,
		readyStamp,
		pendingStamp,
		lost,
		newKid,
		finish,
		setTime,
	} = input;
	const db = context.old.openDatabase();
	const next = (): string => platform.ids.nextId();
	const stopped = id(82);
	const deleted = id(83);
	const orgIds = [ready, pending, stopped, deleted];
	await db.insert(organization).values(
		orgIds.map((orgId) => ({
			id: orgId,
			name: orgId,
			slug: orgId,
			createdAt: new Date(issued * 1000),
			fleetState: orgId === pending ? 'settingUp' : 'ready',
			fleetStampSigningKeyId: orgId === ready ? lost : kid,
		})),
	);
	await db
		.insert(revisions)
		.values([revisionRow(stopped, 'stopped'), revisionRow(deleted, 'deleted')]);
	const store = createSignInStore({
		openDatabase: context.old.openDatabase,
		ownerEmail: 'owner@example.invalid',
		platform,
	});
	const setReadyKey = async (fleetStampSigningKeyId: string | null): Promise<void> => {
		await db.update(organization).set({ fleetStampSigningKeyId }).where(eq(organization.id, ready));
	};
	await setReadyKey(null);
	const listed = await store.organizations.stampedOrganizationRecords();
	check(
		listed.kind === 'available' &&
			listed.value.some(
				(row) =>
					row.id === ready && row.fleetStampSigningKeyId === null && row.fleetStampSent === null,
			),
		'ready organization missing from inventory',
	);
	await finish('guard-rejected');
	await setReadyKey(lost);
	// The runner presents a complete inventory even while the database disagrees.
	await finish('guard-rejected');
	await db.insert(revisions).values(revisionRow(ready, 'active'));
	await finish('guard-rejected');
	await db
		.update(organization)
		.set({ fleetStampSigningKeyId: newKid, fleetStampSent: readyStamp })
		.where(eq(organization.id, ready));
	await finish('guard-rejected');
	check(
		(await custody.kekStore.readDualSlotState()).phase === 'recoveryFenced',
		'premature recovery',
	);
	await db.update(organization).set({ fleetStampSent: null }).where(eq(organization.id, ready));
	await finish();
	check((await custody.kekStore.readDualSlotState()).phase === 'steady', 'recovery still fenced');

	// The same setup stamp that can survive recovery must block routine retirement.
	const snapshot = await custody.readFreshCustodySnapshot();
	const grace = snapshot.keys.find((row) => row.kid === kid);
	check(grace?.slot === 'grace' && snapshot.state?.lifecycleMode === 'normal', 'expected grace');
	const nowSeconds = grace.maxOtherExpEpochSeconds + 30;
	setTime(nowSeconds);
	check(nowSeconds < grace.maxStatementExpEpochSeconds + 30, 'statement protection expired');
	const expectedGen = snapshot.state.keySetGeneration;
	async function blockedRetirement(): Promise<void> {
		const outcome = await custody.retire({ opId: next(), kid, expectedGen });
		check(
			outcome.kind === 'guard-rejected' && outcome.reason === 'stale-or-ineligible',
			'live stamp must block retirement',
		);
	}
	await blockedRetirement();
	await db.insert(revisions).values(revisionRow(pending, 'active'));
	await blockedRetirement();
	await db
		.update(organization)
		.set({ fleetStampSigningKeyId: null, fleetStampSent: pendingStamp })
		.where(eq(organization.id, pending));
	await blockedRetirement();
	await db.update(revisions).set({ state: 'stopped' }).where(eq(revisions.id, pending));
	await setReadyKey(null);
	await blockedRetirement();
	await setReadyKey(newKid);
	const retired = await custody.retire({ opId: next(), kid, expectedGen });
	check(retired.kind === 'committed', 'terminal stamps must permit early retirement');
	const [tombstone] = await db.select().from(keys).where(eq(keys.kid, kid));
	check(
		tombstone?.slot === 'retired' && tombstone.statementReSignVerifiedAt === nowSeconds * 1000,
		'early retirement not recorded',
	);
	await db.delete(revisions).where(inArray(revisions.id, orgIds));
	await db.delete(organization).where(inArray(organization.id, orgIds));
}

export async function checkExpiredSends({
	context,
	platform,
	signer,
	kid,
	apply,
	setTime,
}: Journey & {
	apply: (action: string, fields: Record<string, unknown>) => Promise<string>;
	setTime: (seconds: number) => void;
}): Promise<string> {
	const db = context.old.openDatabase();
	const store = createSignInStore({
		openDatabase: context.old.openDatabase,
		platform,
		ownerEmail: 'owner@example.invalid',
	});
	const example = profileExamples[0];
	check(example?.profile === 'organization-statement', 'statement profile');
	const oldDigest = 'd'.repeat(64);
	const centralDigest = 'c'.repeat(64);
	const modes = ['applied', 'earlier', 'none', 'timeout', 'unavailable', 'contended'] as const;
	const records = await Promise.all(
		modes.map(async (mode, index) => {
			const organizationId = organizationIdSchema.parse(id(110 + index));
			const signed = await signer.signToken({
				...example,
				claims: {
					...example.claims,
					sub: organizationId,
					organization_id: organizationId,
					replaces: oldDigest,
				},
			});
			check(signed.ok && signed.kid === kid, 'fixture sent signature');
			const facts = await readOrganizationStatementFacts(platform.crypto, signed.token);
			return { organizationId, mode, sent: signed.token, facts };
		}),
	);
	await db.insert(organization).values(
		records.map(({ organizationId, sent }) => ({
			id: organizationId,
			name: organizationId,
			slug: organizationId,
			fleetState: 'ready',
			createdAt: new Date(issued * 1000),
			fleetStampDigest: oldDigest,
			fleetStampExpiresAt: issued + 60,
			fleetStampSigningKeyId: kid,
			fleetStampSent: sent,
		})),
	);
	const stagedKid = await apply('stage', { expectedGen: 1 });
	await apply('activate', { expectedGen: 2, stagedKid });
	const now = example.claims.exp + 1;
	setTime(now);
	const accepted = new Map<string, OrganizationStampFacts>();
	const replacements = new Map<string, string | undefined>();
	let reads = 0;
	const props: Omit<OrganizationStampRenewalProps, 'organizationId' | 'deadline'> = {
		...platform,
		stamps: store.organizationStamps,
		revisions: store.revisionDelivery,
		currentSigningKeyId: stagedKid,
		centralClient: {
			async readStatementDigest(organizationId) {
				reads++;
				const record = records.find((item) => item.organizationId === organizationId);
				check(record, 'unexpected stamp lookup');
				const current = accepted.get(organizationId);
				if (current) return { kind: 'current', ...current };
				switch (record.mode) {
					case 'timeout':
					case 'unavailable':
						return { kind: 'unavailable', reason: record.mode };
					case 'none':
						return { kind: 'none' };
					case 'earlier':
						return {
							kind: 'current',
							digest: centralDigest,
							expiresAt: issued + 60,
							signingKeyId: kid,
						};
					case 'contended':
						await db
							.update(organization)
							.set({ fleetStampSent: 'concurrent claim' })
							.where(eq(organization.id, organizationId));
						break;
					case 'applied':
						break;
				}
				return { kind: 'current', ...record.facts };
			},
			async provisionOrganization({ organizationId, organizationStatement }) {
				const facts = await readOrganizationStatementFacts(platform.crypto, organizationStatement);
				check(
					facts.signingKeyId === stagedKid && facts.expiresAt > now,
					'resent expired statement',
				);
				accepted.set(organizationId, facts);
				return { kind: 'provisioned' };
			},
		},
		async sign({ organizationId, replaces }) {
			replacements.set(organizationId, replaces);
			const result = await signer.signToken({
				...example,
				claims: {
					...example.claims,
					sub: organizationId,
					organization_id: organizationId,
					iat: now,
					exp: now + 10368000,
					...(replaces ? { replaces } : {}),
				},
			});
			check(result.ok && result.kid === stagedKid, 'replacement signature');
			return result.token;
		},
	};
	const first = records[0];
	check(first, 'expired fixture');
	const ordinary = await renewOrganizationStampForUse({
		...props,
		organizationId: first.organizationId,
		deadline: new AbortController().signal,
	});
	check(ordinary.renewal.kind === 'sent-expired', 'ordinary traffic settled an expired statement');
	const run = (
		mode: 'recovery' | 'routine-retire',
	): ReturnType<typeof reSignOrganizationsForKeyChange> =>
		reSignOrganizationsForKeyChange(
			{
				...props,
				organizations: store.organizations,
				startDeadline: () => ({ signal: new AbortController().signal, cancel: () => undefined }),
			},
			{ mode },
		);
	const routine = await run('routine-retire');
	check(
		routine.kind === 'unfinished' &&
			routine.organizations.length === records.length &&
			routine.organizations.every(
				(row) => row.kind === 'unfinished' && row.renewal.kind === 'sent-expired',
			) &&
			reads === 0,
		'routine behavior changed',
	);
	const recovery = await run('recovery');
	check(recovery.kind === 'unfinished', 'unanswered requests reported complete');
	const rows = await db.select().from(organization);
	for (const { organizationId, mode, sent, facts } of records) {
		const row = rows.find((item) => item.id === organizationId);
		const outcome = recovery.organizations.find((item) => item.organizationId === organizationId);
		check(row && outcome, 'missing organization');
		if (mode === 'timeout' || mode === 'unavailable') {
			check(
				outcome.kind === 'unfinished' &&
					outcome.renewal.kind === 'unanswered' &&
					outcome.renewal.reason === mode &&
					row.fleetStampSent === sent,
				'uncertain send discarded: ' + mode,
			);
		} else if (mode === 'contended') {
			check(
				outcome.kind === 'unfinished' && row.fleetStampSent === 'concurrent claim',
				'lost concurrent claim',
			);
		} else {
			check(
				outcome.kind === 'current-key' &&
					row.fleetStampSent === null &&
					row.fleetStampSigningKeyId === stagedKid &&
					row.fleetStampDigest === accepted.get(organizationId)?.digest &&
					row.fleetStampRefusedTries === (mode === 'applied' ? 0 : 1),
				'not re-signed: ' + mode,
			);
			check(
				replacements.has(organizationId) &&
					replacements.get(organizationId) ===
						(mode === 'applied' ? facts.digest : mode === 'earlier' ? centralDigest : undefined),
				'incorrect predecessor: ' + mode,
			);
		}
	}
	check(accepted.size === 3 && replacements.size === 3, 'unexpected re-sign');
	return 'expired';
}
