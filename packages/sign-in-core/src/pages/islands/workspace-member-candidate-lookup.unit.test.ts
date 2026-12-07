import { expect, it } from 'vitest';

import { lookupWorkspaceMemberCandidate } from '#sign-in-core/pages/islands/workspace-member-candidate-lookup';

const organizationId = '019a3dce-2000-7000-8000-0000000000a1';
const personId = '019a3dce-2000-7000-8000-0000000000b1';

/** A fetch that answers with `status` and `body` (raw text when a string), keeping what it was sent. */
function answering(
	status: number,
	body: unknown,
): {
	readonly fetch: typeof fetch;
	readonly sent: { readonly url: string; readonly init: RequestInit | undefined }[];
} {
	const sent: { readonly url: string; readonly init: RequestInit | undefined }[] = [];
	return {
		sent,
		fetch: async (input, init): Promise<Response> => {
			sent.push({ url: input instanceof Request ? input.url : String(input), init });
			return typeof body === 'string'
				? new Response(body, { status })
				: Response.json(body, { status });
		},
	};
}

it('posts the email for the page organization, same-origin, and returns the found member', async () => {
	// Arrange
	const central = answering(200, {
		kind: 'candidate',
		candidate: { personId, displayName: 'Added Person', email: 'added@example.com' },
	});

	// Act
	const found = await lookupWorkspaceMemberCandidate(
		{ organizationId, email: 'added@example.com' },
		central.fetch,
	);

	// Assert
	expect(found).toEqual({
		kind: 'candidate',
		candidate: { personId, displayName: 'Added Person', email: 'added@example.com' },
	});
	expect(central.sent).toHaveLength(1);
	expect(central.sent[0]?.url).toBe('/api/auth/organization/workspace-member-candidate');
	expect(central.sent[0]?.init?.method).toBe('POST');
	expect(central.sent[0]?.init?.credentials).toBe('same-origin');
	const rawBody = central.sent[0]?.init?.body;
	expect(typeof rawBody).toBe('string');
	expect(JSON.parse(typeof rawBody === 'string' ? rawBody : '')).toEqual({
		organizationId,
		email: 'added@example.com',
	});
});

it.each([
	{ name: 'not-found', status: 200, body: { kind: 'not-found' }, expected: { kind: 'not-found' } },
	{ name: 'refused', status: 403, body: { kind: 'refused' }, expected: { kind: 'refused' } },
	{
		name: 'unavailable',
		status: 503,
		body: { kind: 'unavailable' },
		expected: { kind: 'unavailable' },
	},
	{
		name: 'a malformed email (400)',
		status: 400,
		body: { error: 'invalid-request' },
		expected: { kind: 'not-found' },
	},
	{
		name: 'a reply outside the contract (an extra member ID)',
		status: 200,
		body: {
			kind: 'candidate',
			candidate: { personId, displayName: 'A', email: 'a@example.com', memberId: 'm-1' },
		},
		expected: { kind: 'unavailable' },
	},
	{ name: 'a non-JSON body', status: 200, body: 'not json', expected: { kind: 'unavailable' } },
])('maps $name', async ({ status, body, expected }) => {
	// Arrange
	const central = answering(status, body);

	// Act
	const found = await lookupWorkspaceMemberCandidate(
		{ organizationId, email: 'someone@example.com' },
		central.fetch,
	);

	// Assert
	expect(found).toEqual(expected);
});

it.each([
	{ status: 500, expected: { kind: 'unavailable' } },
	{ status: 503, expected: { kind: 'unavailable' } },
	{ status: 403, expected: { kind: 'refused' } },
	{ status: 401, expected: { kind: 'refused' } },
	{ status: 201, expected: { kind: 'unavailable' } },
])(
	'never reads a $status reply as a found member, even with a contract-valid candidate body',
	async ({ status, expected }) => {
		// Arrange
		const central = answering(status, {
			kind: 'candidate',
			candidate: { personId, displayName: 'Added Person', email: 'added@example.com' },
		});

		// Act
		const found = await lookupWorkspaceMemberCandidate(
			{ organizationId, email: 'added@example.com' },
			central.fetch,
		);

		// Assert
		expect(found).toEqual(expected);
	},
);

it('answers unavailable when the request never reaches sign-in', async () => {
	// Act
	const found = await lookupWorkspaceMemberCandidate(
		{ organizationId, email: 'someone@example.com' },
		async () => {
			throw new TypeError('network down');
		},
	);

	// Assert
	expect(found).toEqual({ kind: 'unavailable' });
});
