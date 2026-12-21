import * as hegel from '@hegeldev/hegel';
import * as gen from '@hegeldev/hegel/generators';
import { expect, it, vi } from 'vitest';

import {
	centralOrganizationRosterRequestSchema,
	centralOrganizationRosterReplySchema,
	CentralPortalRpcError,
	createCentralOrganizationRosterClient,
	parseCentralOrganizationExistsReplyForRequest,
	parseCentralOrganizationIdsPageReplyForRequest,
} from '#tool-vault-core/central-portal-rpc-contracts';

const organizationId = '019f0000-0000-7000-8000-000000000001';
const otherId = '019f0000-0000-7000-8000-000000000002';
const ids = Array.from(
	{ length: 26 },
	(_, index) => `019f0000-0000-7000-8000-${String(index + 1).padStart(12, '0')}`,
);
const existsRequest = { operation: 'organizationExists', organizationId };
const existsReply = { result: 'organizationExists', organizationId, exists: true };
const firstPage = { operation: 'listOrganizationIdsPage', cursor: null, limit: 25 };
const continuation = { operation: 'listOrganizationIdsPage', cursor: 'page-two', limit: 10 };
const fullPage = {
	result: 'organizationIdsPage',
	organizationIds: ids.slice(0, 25),
	nextCursor: 'page-two',
};
const lastPage = {
	result: 'organizationIdsPage',
	organizationIds: ids.slice(25),
	nextCursor: null,
};
const emptyPage = { ...lastPage, organizationIds: [] };
const invalid = { ok: false, reason: 'invalid_contract' };

it.each([existsRequest, firstPage, continuation])(
	'preserves the closed request %j',
	(request): void => {
		expect(centralOrganizationRosterRequestSchema.parse(request)).toStrictEqual(request);
		expect(
			centralOrganizationRosterRequestSchema.safeParse({ ...request, extra: true }).success,
		).toBe(false);
	},
);

it.each([true, false])('checks the organization even when exists is %s', (exists): void => {
	const reply = { ...existsReply, exists };
	expect(centralOrganizationRosterReplySchema.parse(reply)).toStrictEqual(reply);
	expect(parseCentralOrganizationExistsReplyForRequest({ organizationId }, reply)).toStrictEqual({
		ok: true,
		reply,
	});
	expect(
		parseCentralOrganizationExistsReplyForRequest({ organizationId: otherId }, reply),
	).toStrictEqual({ ok: false, reason: 'organization_mismatch' });
});

it.each([
	[firstPage, fullPage],
	[continuation, lastPage],
	[continuation, emptyPage],
] as const)('preserves a read-only page for %j', (request, reply): void => {
	expect(centralOrganizationRosterReplySchema.parse(reply)).toStrictEqual(reply);
	const result = parseCentralOrganizationIdsPageReplyForRequest(request, reply);
	expect(result).toStrictEqual({ ok: true, reply });
	if (!result.ok) throw new Error(result.reason);
	expect(Object.isFrozen(result.reply.organizationIds)).toBe(true);
});

it('refuses extra fields on both sides and replies for the wrong operation', (): void => {
	const extraExists = { organizationId, extra: true };
	const extraPage = { ...firstPage, extra: true };
	expect(parseCentralOrganizationExistsReplyForRequest(extraExists, existsReply)).toStrictEqual(
		invalid,
	);
	expect(parseCentralOrganizationIdsPageReplyForRequest(extraPage, lastPage)).toStrictEqual(
		invalid,
	);
	for (const reply of [{ ...existsReply, extra: true }, lastPage, { ...existsReply, exists: 1 }])
		expect(parseCentralOrganizationExistsReplyForRequest({ organizationId }, reply)).toStrictEqual(
			invalid,
		);
	for (const reply of [{ ...lastPage, extra: true }, existsReply])
		expect(parseCentralOrganizationIdsPageReplyForRequest(firstPage, reply)).toStrictEqual(invalid);
});

it.each([organizationId.toUpperCase(), '550e8400-e29b-41d4-a716-446655440000'])(
	'rejects request ID %s against a valid reply',
	(id): void => {
		expect(
			parseCentralOrganizationExistsReplyForRequest({ organizationId: id }, existsReply),
		).toStrictEqual(invalid);
	},
);

it.each([organizationId.toUpperCase(), '550e8400-e29b-41d4-a716-446655440000'])(
	'rejects reply ID %s for either operation',
	(id): void => {
		expect(
			parseCentralOrganizationExistsReplyForRequest(
				{ organizationId },
				{ ...existsReply, organizationId: id },
			),
		).toStrictEqual(invalid);
		expect(
			parseCentralOrganizationIdsPageReplyForRequest(firstPage, {
				...lastPage,
				organizationIds: [id],
			}),
		).toStrictEqual(invalid);
	},
);

it.each([0, -1, 26, 1.5])('rejects limit %s against a valid empty page', (limit): void => {
	expect(
		parseCentralOrganizationIdsPageReplyForRequest({ cursor: null, limit }, emptyPage),
	).toStrictEqual(invalid);
});

it('does not coerce a string limit on the wire', (): void => {
	expect(
		centralOrganizationRosterRequestSchema.safeParse({ ...firstPage, limit: '5' }).success,
	).toBe(false);
});

it.each(['', 'page two', 'page\ntwo', 'é', 'a'.repeat(513)])(
	'rejects invalid cursor %j in either direction',
	(cursor): void => {
		expect(
			parseCentralOrganizationIdsPageReplyForRequest({ cursor, limit: 1 }, lastPage),
		).toStrictEqual(invalid);
		expect(
			parseCentralOrganizationIdsPageReplyForRequest(firstPage, {
				...lastPage,
				nextCursor: cursor,
			}),
		).toStrictEqual(invalid);
	},
);

it.each(['a'.repeat(512), 'AZaz09._~+/=-'])(
	'allows cursor %s in either direction',
	(cursor): void => {
		const reply = { ...lastPage, nextCursor: cursor };
		expect(parseCentralOrganizationIdsPageReplyForRequest(firstPage, reply)).toStrictEqual({
			ok: true,
			reply,
		});
		expect(
			parseCentralOrganizationIdsPageReplyForRequest({ cursor, limit: 1 }, lastPage),
		).toStrictEqual({ ok: true, reply: lastPage });
	},
);

it('rejects duplicate IDs and pages above the absolute maximum before checking the requested limit', (): void => {
	for (const organizationIds of [[organizationId, organizationId], ids])
		expect(
			parseCentralOrganizationIdsPageReplyForRequest(firstPage, { ...lastPage, organizationIds }),
		).toStrictEqual(invalid);
});

it('rejects a valid page larger than the requested limit', (): void => {
	expect(
		parseCentralOrganizationIdsPageReplyForRequest(
			{ cursor: null, limit: 2 },
			{ ...lastPage, organizationIds: ids.slice(0, 3) },
		),
	).toStrictEqual({ ok: false, reason: 'page_limit_exceeded' });
});

it('rejects a non-advancing cursor', (): void => {
	expect(
		parseCentralOrganizationIdsPageReplyForRequest(continuation, {
			...lastPage,
			nextCursor: 'page-two',
		}),
	).toStrictEqual({ ok: false, reason: 'cursor_did_not_advance' });
});

it('checks generated pages against their requested size and cursor', (): void => {
	hegel.test(
		(tc) => {
			const limit = tc.draw(gen.integers({ minValue: 1, maxValue: 25 }));
			const size = tc.draw(gen.integers({ minValue: 0, maxValue: 25 }));
			const cursor = tc.draw(gen.sampledFrom([null, 'page-two']));
			const nextCursor = tc.draw(gen.sampledFrom([null, 'page-two', 'page-three']));
			const reply = { ...lastPage, organizationIds: ids.slice(0, size), nextCursor };
			const result = parseCentralOrganizationIdsPageReplyForRequest({ cursor, limit }, reply);
			if (size > limit) expect(result).toStrictEqual({ ok: false, reason: 'page_limit_exceeded' });
			else if (cursor === 'page-two' && nextCursor === 'page-two')
				expect(result).toStrictEqual({ ok: false, reason: 'cursor_did_not_advance' });
			else expect(result).toStrictEqual({ ok: true, reply });
		},
		{ testCases: 200, derandomize: true, database: hegel.Database.disabled },
	);
});

it('posts exact private envelopes without a caller token or automatic redirects', async (): Promise<void> => {
	const requests: Request[] = [];
	const client = createCentralOrganizationRosterClient(async (request) => {
		requests.push(request);
		return Response.json([existsReply, fullPage, lastPage][requests.length - 1]);
	});
	expect(await client.organizationExists({ organizationId })).toStrictEqual(existsReply);
	expect(await client.listOrganizationIdsPage({ cursor: null, limit: 25 })).toStrictEqual(fullPage);
	expect(await client.listOrganizationIdsPage({ cursor: 'page-two', limit: 10 })).toStrictEqual(
		lastPage,
	);
	for (const request of requests) {
		expect(request.url).toBe('https://central.internal/internal/organization-roster');
		expect(request.method).toBe('POST');
		expect(request.headers.get('content-type')).toBe('application/json');
		expect(request.headers.get('x-central-entry')).toBe('private-mcp-portal');
		expect(request.headers.has('authorization')).toBe(false);
		expect(request.redirect).toBe('manual');
	}
	expect(await Promise.all(requests.map((request) => request.text()))).toStrictEqual([
		'{"operation":"organizationExists","organizationId":"019f0000-0000-7000-8000-000000000001"}',
		'{"operation":"listOrganizationIdsPage","cursor":null,"limit":25}',
		'{"operation":"listOrganizationIdsPage","cursor":"page-two","limit":10}',
	]);
});

it('rejects malformed requests before sending anything', async (): Promise<void> => {
	const fetchCentral = vi.fn(async () => Response.json(emptyPage));
	const client = createCentralOrganizationRosterClient(fetchCentral);
	await expect(
		client.organizationExists({ organizationId: organizationId.toUpperCase() }),
	).rejects.toThrow();
	await expect(client.listOrganizationIdsPage({ cursor: null, limit: 26 })).rejects.toThrow();
	expect(fetchCentral).toHaveBeenCalledTimes(0);
});

it.each([201, 302, 500])(
	'cancels an HTTP %i body and rejects the response',
	async (status): Promise<void> => {
		const cancel = vi.fn();
		const response = new Response(new ReadableStream({ cancel }), { status });
		const client = createCentralOrganizationRosterClient(async () => response);
		await expect(client.organizationExists({ organizationId })).rejects.toBeInstanceOf(
			CentralPortalRpcError,
		);
		expect(cancel).toHaveBeenCalledTimes(1);
	},
);

it('rejects malformed JSON and violations of the original request', async (): Promise<void> => {
	const malformed = createCentralOrganizationRosterClient(async () => new Response('{'));
	await expect(malformed.organizationExists({ organizationId })).rejects.toBeInstanceOf(
		CentralPortalRpcError,
	);
	const exists = createCentralOrganizationRosterClient(async () => Response.json(existsReply));
	await expect(exists.organizationExists({ organizationId: otherId })).rejects.toBeInstanceOf(
		CentralPortalRpcError,
	);
	const page = createCentralOrganizationRosterClient(async () => Response.json(fullPage));
	await expect(page.listOrganizationIdsPage({ cursor: null, limit: 1 })).rejects.toBeInstanceOf(
		CentralPortalRpcError,
	);
	await expect(
		page.listOrganizationIdsPage({ cursor: 'page-two', limit: 25 }),
	).rejects.toBeInstanceOf(CentralPortalRpcError);
});
