import { describe, expect, it } from 'vitest';

import {
	listOrganizationMachinesRequestSchema,
	listOrganizationMachinesResponseSchema,
	machinePresenceSchema,
	machineStateSchema,
	machineWorkspaceAllowanceSchema,
} from './machine-list-schema';

describe('D9 ListOrganizationMachines wire contract schemas', () => {
	it('separates workspace withdrawal from enrollment revocation', (): void => {
		const allowance = { workspaceId: 'design', updatedAtMillis: 1 };
		expect(
			machineWorkspaceAllowanceSchema.safeParse({ ...allowance, state: 'withdrawn' }).success,
		).toBe(true);
		expect(
			machineWorkspaceAllowanceSchema.safeParse({ ...allowance, state: 'revoked' }).success,
		).toBe(false);
		expect(machineStateSchema.safeParse('revoked').success).toBe(true);
		expect(machineStateSchema.safeParse('withdrawn').success).toBe(false);
	});
	it('accepts a valid paginated request and rejects out-of-range limits', () => {
		expect(
			listOrganizationMachinesRequestSchema.safeParse({
				operationId: 'op-list-machines-01',
				after: 'mac-studio-01',
				limit: 50,
				stateFilter: 'active',
			}).success,
		).toBe(true);

		expect(
			listOrganizationMachinesRequestSchema.safeParse({
				operationId: 'op-list-machines-02',
				limit: 101,
			}).success,
		).toBe(false);

		expect(
			listOrganizationMachinesRequestSchema.safeParse({
				operationId: 'op-list-machines-03',
				limit: 0,
			}).success,
		).toBe(false);
	});

	it('validates the 3-arm machine presence union (connected, offline, unknown)', () => {
		expect(
			machinePresenceSchema.safeParse({
				kind: 'connected',
				connectedSinceMillis: 1_796_076_000_000,
			}).success,
		).toBe(true);
		expect(
			machinePresenceSchema.safeParse({
				kind: 'offline',
				lastSeenAtMillis: null,
			}).success,
		).toBe(true);
		expect(machinePresenceSchema.safeParse({ kind: 'unknown' }).success).toBe(true);
		expect(machinePresenceSchema.safeParse({ kind: 'idle' }).success).toBe(false);
	});

	it('validates a full ListOrganizationMachinesResponse with inline allowedWorkspaces', () => {
		const parsed = listOrganizationMachinesResponseSchema.safeParse({
			machines: [
				{
					machineId: 'mac-studio-01',
					enrollmentId: 'enr-01a22e',
					enrollmentGeneration: 1,
					label: 'Mac Studio (Office)',
					state: 'active',
					presence: { kind: 'connected', connectedSinceMillis: 1_796_076_000_000 },
					allowedWorkspaces: [
						{
							workspaceId: 'ws-default-test',
							workspaceName: 'default-test',
							state: 'active',
							updatedAtMillis: 1_796_076_100_000,
						},
					],
					createdAtMillis: 1_796_000_000_000,
					updatedAtMillis: 1_796_076_100_000,
				},
			],
			next: null,
		});
		expect(parsed.success).toBe(true);
	});
});
