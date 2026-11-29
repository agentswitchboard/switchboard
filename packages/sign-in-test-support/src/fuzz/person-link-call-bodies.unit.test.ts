import { encodePersonLinkCall } from '@agent-collaboration/sign-in-core';
import { expect, it } from 'vitest';

import { controlledSignInIds } from '#sign-in-test-support/test-fixtures/controlled-sign-in-clock';

import { personLinkNumberFieldVariants } from './person-link-call-bodies';

const organizationId = '019a3dce-2000-7000-8000-000000000001';

it('covers near-valid, boundary and wrong-type limits of both paging calls', (): void => {
	// Arrange / Act
	const variants = personLinkNumberFieldVariants(() => controlledSignInIds.nextId());
	// Assert: each paging call meets -1, 0, 1, 100, 101 and null.
	for (const call of ['listOrganizationWorkspaces', 'readOrganizationChangeRecords'])
		expect(
			variants
				.filter((variant) => variant.call === call)
				.map(({ mutation, value }) => `${mutation}:${String(value)}`),
		).toEqual([
			'valid:100',
			'near-valid:-1',
			'boundary:0',
			'boundary:1',
			'boundary:101',
			'wrong-type:null',
		]);
});

it("sign-in's encoder refuses every out-of-range or mistyped limit before a frame is written, and encodes the in-range ones", (): void => {
	// Arrange
	const variants = personLinkNumberFieldVariants(() => controlledSignInIds.nextId());
	for (const variant of variants) {
		// Act
		const encode = (): string =>
			encodePersonLinkCall({
				call: variant.call,
				correlationId: controlledSignInIds.nextId(),
				organizationId,
				// The encoder's own parse is the boundary under test; the body arrives as data.
				body: JSON.parse(JSON.stringify(variant.body)),
			});
		// Assert
		if (variant.inRange) expect(JSON.parse(encode()).request.envelope.body).toEqual(variant.body);
		else expect(encode, `${variant.call} ${variant.mutation}:${String(variant.value)}`).toThrow();
	}
});
