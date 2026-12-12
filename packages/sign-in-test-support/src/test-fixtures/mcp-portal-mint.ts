import {
	mcpPortalTokenAnswerSchema,
	mcpPortalTokenPath,
	mcpConnectGrantAnswerSchema,
	mcpConnectGrantPath,
} from '@agent-collaboration/sign-in-core';
import { expect } from 'vitest';
import type { z } from 'zod';

import {
	sendExactly,
	type MintAnswer,
} from '#sign-in-test-support/test-fixtures/direct-person-link';
import type { FleetFixture } from '#sign-in-test-support/test-fixtures/fleet-cli-fixture';

export function browserMint(
	fixture: FleetFixture,
	path: string,
	body: string,
): Promise<MintAnswer> {
	const { issuer } = fixture.target;
	return sendExactly({
		url: new URL(path, issuer),
		method: 'POST',
		headers: {
			cookie: fixture.cookie,
			origin: new URL(issuer).origin,
			'sec-fetch-site': 'same-origin',
			'content-type': 'application/json',
		},
		body,
	});
}

export async function mintPortalCaller(
	fixture: FleetFixture,
	workspaceId: string,
): Promise<z.infer<typeof mcpPortalTokenAnswerSchema>> {
	const answer = await browserMint(
		fixture,
		mcpPortalTokenPath({ organizationId: fixture.target.organizationId, workspaceId }),
		'{}',
	);
	expect(answer.status).toBe(200);
	expect(answer.headers.get('cache-control')).toBe('no-store');
	return mcpPortalTokenAnswerSchema.parse(answer.body);
}

export async function mintConnectGrant(
	fixture: FleetFixture,
	workspaceId?: string,
): Promise<z.infer<typeof mcpConnectGrantAnswerSchema>> {
	const answer = await browserMint(
		fixture,
		mcpConnectGrantPath(fixture.target.organizationId),
		JSON.stringify({ workspaceId }),
	);
	expect(answer.status).toBe(200);
	expect(answer.headers.get('cache-control')).toBe('no-store');
	return mcpConnectGrantAnswerSchema.parse(answer.body);
}
