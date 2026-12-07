import { member, session, user } from '@agent-collaboration/sign-in-core';
import { eq } from 'drizzle-orm';
import { afterAll, expect, it } from 'vitest';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import {
	createSharedOrganizationReadScenarioLease,
	expectUnchangedOrganizationRead,
	inviteOrganizationReadPerson,
	joinOrganizationReadPerson,
	requestOrganizationRead,
	runOrganizationReadCases,
	type OrganizationReadScenario,
} from '#sign-in-test-support/test-fixtures/organization-read-scenario';
import { peoplePost } from '#sign-in-test-support/test-fixtures/people-browser-login';

useControlledSignInClock();

/*
 * The workspace Add member lookup on the real host (Node SQLite, or workerd D1 under
 * SIGN_IN_TEST_HOST=cloudflare): any active member of the requested organization, whichever
 * organization is their current choice, resolves one exact email to one active member, and every
 * other email gets one identical not-found (V5). The owner People list stays refused to a member.
 */

const scenarioLease = createSharedOrganizationReadScenarioLease();
afterAll(async (): Promise<void> => scenarioLease.close());

const candidatePath = '/api/auth/organization/workspace-member-candidate';

function requestCandidate(props: {
	readonly scenario: OrganizationReadScenario;
	readonly email: string;
	readonly cookie?: string;
	readonly organizationId?: string;
}): Promise<Response> {
	return props.scenario.harness.auth(candidatePath, {
		method: 'POST',
		headers: {
			cookie: props.cookie ?? props.scenario.ownerCookie,
			'content-type': 'application/json',
		},
		body: JSON.stringify({
			organizationId: props.organizationId ?? props.scenario.organizationId,
			email: props.email,
		}),
	});
}

/** The display name sign-in stored for one person. */
async function storedName(scenario: OrganizationReadScenario, personId: string): Promise<string> {
	const [row] = await scenario.harness.database
		.select({ name: user.name })
		.from(user)
		.where(eq(user.id, personId));
	if (row === undefined) throw new Error(`No user row for ${personId}`);
	return row.name;
}

it('workspace member lookup: the owner and a non-owner member each resolve an active member by exact email, ignoring case, with no writes', async (): Promise<void> => {
	await scenarioLease.withScenario(async (scenario): Promise<void> => {
		// Arrange: an active non-owner member, who is also the caller of the second read.
		const added = await joinOrganizationReadPerson({ scenario, email: 'added@example.invalid' });
		const candidate = {
			personId: added.personId,
			displayName: await storedName(scenario, added.personId),
			email: 'added@example.invalid',
		};
		const owner = {
			personId: scenario.ownerId,
			displayName: await storedName(scenario, scenario.ownerId),
			email: 'owner@example.invalid',
		};

		// Act / Assert: exactly the three released fields, nothing about membership rows or roles.
		await expectUnchangedOrganizationRead({
			harness: scenario.harness,
			request: () => requestCandidate({ scenario, email: '  ADDED@Example.Invalid ' }),
			status: 200,
			body: { kind: 'candidate', candidate },
		});
		await expectUnchangedOrganizationRead({
			harness: scenario.harness,
			request: () =>
				requestCandidate({ scenario, email: 'owner@example.invalid', cookie: added.cookie }),
			status: 200,
			body: { kind: 'candidate', candidate: owner },
		});
	});
});

it('workspace member lookup: an invitation, a removed member, another organization’s member and an unknown email get one byte-identical not-found', async (): Promise<void> => {
	await scenarioLease.withScenario(async (scenario): Promise<void> => {
		// Arrange
		const { harness } = scenario;
		await inviteOrganizationReadPerson({ scenario, email: 'invited@example.invalid' });
		const removed = await joinOrganizationReadPerson({
			scenario,
			email: 'removed@example.invalid',
		});
		expect(
			(
				await peoplePost(
					harness,
					'remove-member',
					{ organizationId: scenario.organizationId, memberIdOrEmail: 'removed@example.invalid' },
					scenario.ownerCookie,
				)
			).status,
		).toBe(200);
		expect(
			await harness.database.select().from(member).where(eq(member.userId, removed.personId)),
		).toEqual([]);
		await joinOrganizationReadPerson({
			scenario,
			email: 'elsewhere@example.invalid',
			organizationId: scenario.otherOrganizationId,
		});

		// Act
		const bodies: string[] = [];
		await runOrganizationReadCases(
			[
				'invited@example.invalid',
				'removed@example.invalid',
				'elsewhere@example.invalid',
				'nobody@example.invalid',
			],
			async (email): Promise<void> => {
				bodies.push(
					await expectUnchangedOrganizationRead({
						harness,
						request: () => requestCandidate({ scenario, email }),
						status: 200,
						body: { kind: 'not-found' },
					}),
				);
			},
		);

		// Assert: no answer tells the four apart.
		expect(new Set(bodies).size).toBe(1);
	});
});

it('workspace member lookup: refuses a signed-out caller and another organization’s member, and rejects malformed bodies, with no writes', async (): Promise<void> => {
	await scenarioLease.withScenario(async (scenario): Promise<void> => {
		// Arrange: a person whose only (and current) organization is the other one.
		const { harness } = scenario;
		const foreign = await joinOrganizationReadPerson({
			scenario,
			email: 'foreign@example.invalid',
			organizationId: scenario.otherOrganizationId,
		});

		// Act / Assert
		await expectUnchangedOrganizationRead({
			harness,
			request: () => requestCandidate({ scenario, email: 'owner@example.invalid', cookie: '' }),
			status: 401,
			body: { kind: 'refused' },
		});
		await expectUnchangedOrganizationRead({
			harness,
			request: () =>
				requestCandidate({ scenario, email: 'owner@example.invalid', cookie: foreign.cookie }),
			status: 403,
			body: { kind: 'refused' },
		});
		await runOrganizationReadCases(
			[
				[
					'application/json',
					JSON.stringify({ organizationId: scenario.organizationId, email: '' }),
				],
				[
					'application/json',
					JSON.stringify({
						organizationId: scenario.organizationId,
						email: 'owner@example.invalid',
						memberId: 'extra',
					}),
				],
				['application/json', '{'],
				['text/plain', JSON.stringify({ organizationId: scenario.organizationId, email: 'a@b.c' })],
			] as const,
			async ([contentType, body]): Promise<void> => {
				await expectUnchangedOrganizationRead({
					harness,
					request: () =>
						harness.auth(candidatePath, {
							method: 'POST',
							headers: { cookie: scenario.ownerCookie, 'content-type': contentType },
							body,
						}),
					status: 400,
					body: { error: 'invalid-request' },
				});
			},
		);
		// GET is not offered: the outer fence answers the generic not-found.
		const get = await harness.auth(candidatePath, {
			method: 'GET',
			headers: { cookie: scenario.ownerCookie },
		});
		expect(get.status).toBe(404);
	});
});

it('workspace member lookup: a member of two organizations, with the first current, resolves a member of the second; a member of the second only is refused the first', async (): Promise<void> => {
	await scenarioLease.withScenario(async (scenario): Promise<void> => {
		// Arrange: the owner belongs to the scenario organization (current) and created the other
		// one; the second member belongs to the other organization only.
		const { harness } = scenario;
		const secondMember = await joinOrganizationReadPerson({
			scenario,
			email: 'second-org@example.invalid',
			organizationId: scenario.otherOrganizationId,
		});
		expect(
			await harness.database
				.select({ activeOrganizationId: session.activeOrganizationId })
				.from(session)
				.where(eq(session.id, scenario.ownerSessionId)),
		).toEqual([{ activeOrganizationId: scenario.organizationId }]);

		// Act / Assert
		await expectUnchangedOrganizationRead({
			harness,
			request: () =>
				requestCandidate({
					scenario,
					email: 'second-org@example.invalid',
					organizationId: scenario.otherOrganizationId,
				}),
			status: 200,
			body: {
				kind: 'candidate',
				candidate: {
					personId: secondMember.personId,
					displayName: await storedName(scenario, secondMember.personId),
					email: 'second-org@example.invalid',
				},
			},
		});
		await expectUnchangedOrganizationRead({
			harness,
			request: () =>
				requestCandidate({
					scenario,
					email: 'owner@example.invalid',
					organizationId: scenario.organizationId,
					cookie: secondMember.cookie,
				}),
			status: 403,
			body: { kind: 'refused' },
		});
	});
});

it('workspace member lookup: a member it serves is still refused the owner People list (V5 unchanged)', async (): Promise<void> => {
	await scenarioLease.withScenario(async (scenario): Promise<void> => {
		// Arrange
		const plain = await joinOrganizationReadPerson({ scenario, email: 'plain@example.invalid' });

		// Act
		const lookup = await requestCandidate({
			scenario,
			email: 'owner@example.invalid',
			cookie: plain.cookie,
		});
		const list = await requestOrganizationRead({ scenario, kind: 'list', cookie: plain.cookie });

		// Assert
		expect(lookup.status).toBe(200);
		expect(await lookup.json()).toMatchObject({ kind: 'candidate' });
		expect(list.status).toBe(403);
		expect(await list.json()).toEqual({ kind: 'refused' });
		expect(list.headers.get('cache-control')).toBe('no-store');
	});
});
