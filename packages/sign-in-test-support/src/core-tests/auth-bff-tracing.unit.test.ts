import { expect, it, vi } from 'vitest';

import { createFirstPartyWebFixture } from '#sign-in-test-support/core-tests/first-party-web-fixture';
import { storageCaseTime } from '#sign-in-test-support/storage-cases/storage-case-context';

import { createAuthBffService } from '../../../sign-in-core/src/better-auth/auth-bff-service';
import { uuid7Schema } from '../../../sign-in-core/src/contracts/sign-in-platform';
import { noopSignInTracer } from '../../../sign-in-core/src/contracts/sign-in-tracing';
import { personIdSchema } from '../../../sign-in-core/src/storage/models/sign-in-store';

it('carries the AuthBff tracer through the real signed-in route context handler', async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(storageCaseTime);
	try {
		const fixture = await createFirstPartyWebFixture();
		try {
			const tracer = { ...noopSignInTracer };
			const spans = vi.spyOn(tracer, 'withSpan');
			const bff = createAuthBffService(fixture.configuration, { tracer });
			const result = await bff.readSignedInRouteContext({
				sid: uuid7Schema.parse(fixture.sid),
				sub: personIdSchema.parse(fixture.sub),
				route: '/approvals?private=fixture',
			});
			expect(result).toMatchObject({
				ok: true,
				context: { kind: 'signed-in-app', navigation: { page: '/approvals' } },
			});
			expect(spans.mock.calls.map(([name, attributes]) => [name, attributes])).toEqual([
				['sign-in.signed-in-nav.account', { 'url.route': '/approvals' }],
				['sign-in.signed-in-nav.render', { 'url.route': '/approvals' }],
			]);
		} finally {
			fixture.close();
		}
	} finally {
		vi.useRealTimers();
	}
});
