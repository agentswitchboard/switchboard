import { expect, it } from 'vitest';
import { z } from 'zod';

import {
	createOrganizationAdminLink,
	loadOrganizationAdminOverview,
	type PersonLinkConnection,
} from '#sign-in-core/pages/islands/organization-admin-calls';
import {
	personLinkReconnectCloseCode,
	type PersonLinkSocketEvent,
} from '#sign-in-core/person-link/person-link-calls';
import { organizationIdSchema } from '#sign-in-core/storage/models/sign-in-store';

const organizationId = organizationIdSchema.parse('019a3dce-2000-7000-8000-0000000000a1');
const workspaceIds = [
	'019a3dce-2000-7000-8000-0000000000b1',
	'019a3dce-2000-7000-8000-0000000000b2',
	'019a3dce-2000-7000-8000-0000000000b3',
];
const sentFrameSchema = z.object({
	correlationId: z.string(),
	request: z.object({ call: z.string() }),
});

/** What central does with a workspace lookup: close the link 4104, or refuse the call itself. */
type LookupScript = 'close-4104' | 'refuse-authority-lapsed';

/**
 * Central over scripted links: each link answers the change records with one `workspaceCreated`
 * record per workspace, and meets each lookup with `lookup`. Every link opened (each one a mint)
 * and every lookup sent are counted.
 */
function scriptedCentral(lookup: LookupScript): {
	readonly opened: () => number;
	readonly lookups: () => number;
	readonly openPersonLink: () => Promise<PersonLinkConnection>;
} {
	let opened = 0;
	let lookups = 0;
	return {
		opened: () => opened,
		lookups: () => lookups,
		openPersonLink: async (): Promise<PersonLinkConnection> => {
			opened += 1;
			let open = true;
			const replies: PersonLinkSocketEvent[] = [];
			return {
				kind: 'open',
				isOpen: () => open,
				close: (): void => {
					open = false;
				},
				socket: {
					send: (text: string): void => {
						const frame = sentFrameSchema.parse(JSON.parse(text));
						if (frame.request.call === 'readOrganizationChangeRecords') {
							replies.push(answered(frame.correlationId, frame.request.call, recordsAnswer()));
							return;
						}
						lookups += 1;
						if (lookup === 'close-4104') {
							open = false;
							replies.push({ kind: 'closed', code: personLinkReconnectCloseCode });
							return;
						}
						replies.push({
							kind: 'text',
							text: JSON.stringify({
								kind: 'centralCallReply',
								correlationId: frame.correlationId,
								result: { kind: 'refused', reason: { kind: 'authorityLapsed', cause: 'revoked' } },
							}),
						});
					},
					next: async (): Promise<PersonLinkSocketEvent> =>
						replies.shift() ?? { kind: 'closed', code: 1006 },
				},
			};
		},
	};
}

function recordsAnswer(): unknown {
	return {
		result: 'records',
		next: null,
		records: workspaceIds.map((targetId, index) => ({
			kind: 'workspaceCreated',
			id: `019a3dce-2000-7000-8000-0000000000c${String(index)}`,
			requestId: `request-${String(index)}`,
			origin: { kind: 'person', personId: 'person', permissionChecked: 'workspace.create' },
			targetId,
			createdAtMillis: 1,
		})),
	};
}

function answered(correlationId: string, call: string, body: unknown): PersonLinkSocketEvent {
	return {
		kind: 'text',
		text: JSON.stringify({
			kind: 'centralCallReply',
			correlationId,
			result: { kind: 'answered', reply: { call, envelope: { target: organizationId, body } } },
		}),
	};
}

function adminLink(
	central: ReturnType<typeof scriptedCentral>,
): ReturnType<typeof createOrganizationAdminLink> {
	let ids = 0x100;
	return createOrganizationAdminLink({
		organizationId,
		ports: {
			openPersonLink: central.openPersonLink,
			nextId: (): string => {
				ids += 1;
				return `019a3dce-2000-7000-8000-000000000${ids.toString(16)}`;
			},
		},
	});
}

it.each<{ readonly lookup: LookupScript; readonly expected: unknown }>([
	{ lookup: 'close-4104', expected: { kind: 'unavailable' } },
	{ lookup: 'refuse-authority-lapsed', expected: { kind: 'refused', reason: 'authorityLapsed' } },
])(
	'a workspace lookup met with $lookup stops the overview at the first failure: no re-mint per workspace',
	async ({ lookup, expected }): Promise<void> => {
		// Arrange
		const central = scriptedCentral(lookup);
		const link = adminLink(central);

		// Act
		const overview = await loadOrganizationAdminOverview({
			link,
			confirmSecondFactor: async () => false,
		});
		link.close();

		// Assert: one link for the records, and the one lookup that failed; nothing after it.
		expect(overview).toEqual(expected);
		expect(central.lookups()).toBe(1);
		expect(central.opened()).toBe(1);
	},
);
