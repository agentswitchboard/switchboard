import { afterEach, expect, it } from 'vitest';
import { z } from 'zod';

import {
	openBrowserPersonLink,
	type BrowserPersonLinkPorts,
} from '#sign-in-core/pages/islands/browser-person-link';
import { createOrganizationAdminLink } from '#sign-in-core/pages/islands/organization-admin-calls';
import { personLinkReconnectCloseCode } from '#sign-in-core/person-link/person-link-calls';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

/**
 * A page session's calls share one minted link (Lead, 29 Nov, decision 5a): both mints share one
 * 30-per-60-second bucket, so a page mints once, opens one socket, and correlates each call on it.
 * It mints again only when that socket is closed or refused.
 */

const organizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1');
const centralUrl = `ws://127.0.0.1:9/v1/organizations/${organizationId}/ws/web`;
const sentFrameSchema = z.strictObject({
	kind: z.literal('callCentral'),
	correlationId: z.string(),
	request: z.strictObject({
		call: z.string(),
		envelope: z.strictObject({ target: z.string(), body: z.record(z.string(), z.unknown()) }),
	}),
});

/** Central's side of one browser socket: it opens at once and answers each call on that socket. */
class AnsweringWebSocket extends EventTarget {
	static readonly constructed: AnsweringWebSocket[] = [];
	readyState = 0;
	readonly correlationIds: string[] = [];
	constructor(
		readonly url: string,
		readonly protocols: string[],
	) {
		super();
		AnsweringWebSocket.constructed.push(this);
		queueMicrotask((): void => {
			this.readyState = 1;
			this.dispatchEvent(new Event('open'));
		});
	}
	send(text: string): void {
		const frame = sentFrameSchema.parse(JSON.parse(text));
		this.correlationIds.push(frame.correlationId);
		queueMicrotask((): void => {
			this.dispatchEvent(
				new MessageEvent('message', {
					data: JSON.stringify({
						kind: 'centralCallReply',
						correlationId: frame.correlationId,
						result: {
							kind: 'answered',
							reply: {
								call: frame.request.call,
								envelope: {
									target: frame.request.envelope.target,
									body: { workspaces: [], next: null },
								},
							},
						},
					}),
				}),
			);
		});
	}
	close(): void {
		this.readyState = 3;
	}
	closeFromCentral(code: number): void {
		this.readyState = 3;
		this.dispatchEvent(new CloseEvent('close', { code }));
	}
}

function pageSession(): {
	readonly mints: unknown[];
	readonly link: ReturnType<typeof createOrganizationAdminLink>;
} {
	const mints: unknown[] = [];
	let tokens = 0;
	const ports: BrowserPersonLinkPorts = {
		fetch: async (input, init): Promise<Response> => {
			mints.push({ input, body: init.body });
			tokens += 1;
			return Response.json({ token: `token-${String(tokens)}`, url: centralUrl });
		},
		WebSocket: AnsweringWebSocket,
	};
	let ids = 0x100;
	const link = createOrganizationAdminLink({
		organizationId,
		ports: {
			openPersonLink: async (requested) =>
				openBrowserPersonLink({ organizationId: requested, ports }),
			nextId: (): string => {
				ids += 1;
				return `019a3dce-2000-7000-8000-000000000${ids.toString(16)}`;
			},
		},
	});
	return { mints, link };
}

const listCall = (operationId: string) =>
	({
		call: 'listOrganizationWorkspaces',
		body: { operationId, after: null, limit: 100 },
	}) as const;
const noSecondFactor = async (): Promise<boolean> => false;

afterEach(() => {
	AnsweringWebSocket.constructed.length = 0;
});

it('a page making several calls mints once, opens one socket and correlates every call on it', async (): Promise<void> => {
	// Arrange
	const { mints, link } = pageSession();

	// Act: three calls from one page session.
	const outcomes = [];
	for (const operationId of [
		'019a3dce-2000-7000-8000-000000000001',
		'019a3dce-2000-7000-8000-000000000002',
		'019a3dce-2000-7000-8000-000000000003',
	])
		outcomes.push(await link.call(listCall(operationId), noSecondFactor));
	link.close();

	// Assert
	expect(outcomes.map((outcome) => outcome.kind)).toEqual(['answered', 'answered', 'answered']);
	expect(mints).toHaveLength(1);
	expect(AnsweringWebSocket.constructed).toHaveLength(1);
	const correlationIds = AnsweringWebSocket.constructed[0]?.correlationIds ?? [];
	expect(correlationIds).toHaveLength(3);
	expect(new Set(correlationIds).size).toBe(3);
});

it('mints again only after central closes the shared socket, and then reuses the new one', async (): Promise<void> => {
	// Arrange
	const { mints, link } = pageSession();
	await link.call(listCall('019a3dce-2000-7000-8000-000000000001'), noSecondFactor);

	// Act: central ends the link (person authority changed), then the page calls twice more.
	AnsweringWebSocket.constructed[0]?.closeFromCentral(personLinkReconnectCloseCode);
	await link.call(listCall('019a3dce-2000-7000-8000-000000000002'), noSecondFactor);
	await link.call(listCall('019a3dce-2000-7000-8000-000000000003'), noSecondFactor);
	link.close();

	// Assert: one fresh mint (no recovery flag: the first link did open) and one new socket.
	expect(mints).toEqual([
		{ input: `/api/fleet/organizations/${organizationId}/ws/web-token`, body: '{}' },
		{ input: `/api/fleet/organizations/${organizationId}/ws/web-token`, body: '{}' },
	]);
	expect(AnsweringWebSocket.constructed.map((socket) => socket.correlationIds.length)).toEqual([
		1, 2,
	]);
	expect(AnsweringWebSocket.constructed.map((socket) => socket.protocols[1])).toEqual([
		'bearer.token-1',
		'bearer.token-2',
	]);
});
