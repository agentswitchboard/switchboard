import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';

import { createFirstPartyWebFixture } from '#sign-in-test-support/core-tests/first-party-web-fixture';
import { storageCaseTime } from '#sign-in-test-support/storage-cases/storage-case-context';
import { createControlledCentralProvisioning } from '#sign-in-test-support/test-fixtures/controlled-central-provisioning';

import { createAuthBffService } from '../../../sign-in-core/src/better-auth/auth-bff-service';
import { createCentralLinkClient } from '../../../sign-in-core/src/central-link/central-link-client';
import { uuid7Schema } from '../../../sign-in-core/src/contracts/sign-in-platform';
import type { SignInRequestLimiter } from '../../../sign-in-core/src/request-limits/request-limit-policy';
import { createAuthorizationFenceMutations } from '../../../sign-in-core/src/storage/authorization-fence-mutations';
import {
	organizationIdSchema,
	personIdSchema,
} from '../../../sign-in-core/src/storage/models/sign-in-store';
import { session, user } from '../../../sign-in-core/src/storage/sign-in-schema';

it('isolates real AuthBff web-token admission budgets by verified person', async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(storageCaseTime);
	const fixture = await createFirstPartyWebFixture();
	try {
		const original = (
			await fixture.database.select().from(session).where(eq(session.id, fixture.sid))
		)[0];
		if (original === undefined) throw new Error('Missing fixture session');
		const organizationId = organizationIdSchema.parse(fixture.configuration.platform.ids.nextId());
		const fences = createAuthorizationFenceMutations(fixture.configuration);
		await fences.createOrganization({
			id: organizationId,
			name: 'Rate isolation organization',
			slug: 'rate-isolation',
			fleetState: 'ready',
			createdAt: new Date(storageCaseTime),
		});
		await fences.createMember({
			id: fixture.configuration.platform.ids.nextId(),
			userId: fixture.sub,
			organizationId,
			role: 'owner',
			createdAt: new Date(storageCaseTime),
		});
		await fixture.database
			.update(session)
			.set({ activeOrganizationId: organizationId })
			.where(eq(session.id, fixture.sid));
		const otherPerson = personIdSchema.parse(fixture.configuration.platform.ids.nextId());
		const otherSession = uuid7Schema.parse(fixture.configuration.platform.ids.nextId());
		await fixture.database.insert(user).values({
			id: otherPerson,
			name: 'Second synthetic person',
			email: 'bff-person-b@example.invalid',
			emailVerified: true,
			twoFactorEnabled: true,
			secondFactorSetAt: storageCaseTime,
			createdAt: new Date(storageCaseTime),
			updatedAt: new Date(storageCaseTime),
		});
		await fixture.database.insert(session).values({
			...original,
			id: otherSession,
			userId: otherPerson,
			activeOrganizationId: organizationId,
			token: 'synthetic-bff-person-b-session',
		});
		await fences.createMember({
			id: fixture.configuration.platform.ids.nextId(),
			userId: otherPerson,
			organizationId,
			role: 'member',
			createdAt: new Date(storageCaseTime),
		});
		const budgets = new Map<string, number>();
		const observed: string[] = [];
		const limiter: SignInRequestLimiter = {
			allow: async ({ requestClass, address }) => {
				const key = `${requestClass}:${address}`;
				observed.push(key);
				const calls = (budgets.get(key) ?? 0) + 1;
				budgets.set(key, calls);
				return calls <= 1 ? { kind: 'allowed' } : { kind: 'limited', retryAfterSeconds: 60 };
			},
		};
		const central = createControlledCentralProvisioning();
		central.replyWith('provisioned');
		const bff = createAuthBffService({
			...fixture.configuration,
			platform: {
				...fixture.configuration.platform,
				requestLimiter: limiter,
				centralClient: createCentralLinkClient(central),
			},
		});
		const first = {
			sid: uuid7Schema.parse(fixture.sid),
			sub: personIdSchema.parse(fixture.sub),
			organizationId,
		};
		const second = { sid: otherSession, sub: otherPerson, organizationId };
		const firstMint = await bff.mintPersonLinkWebToken(first);
		expect(firstMint, firstMint.ok ? 'minted' : JSON.stringify(firstMint)).toMatchObject({
			ok: true,
		});
		expect(await bff.mintPersonLinkWebToken(first)).toEqual({
			ok: false,
			refusal: { kind: 'rate-limited', retryAfterSeconds: 60 },
		});
		expect(await bff.mintPersonLinkWebToken(second)).toMatchObject({ ok: true });
		expect(observed).toEqual([
			`person-link-token:bff-person:${fixture.sub}`,
			`person-link-token:bff-person:${fixture.sub}`,
			`person-link-token:bff-person:${otherPerson}`,
		]);
	} finally {
		fixture.close();
		vi.useRealTimers();
	}
});
