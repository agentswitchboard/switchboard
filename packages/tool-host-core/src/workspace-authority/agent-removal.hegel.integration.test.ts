import type { AgentManagementAuthority } from '@agent-collaboration/tool-host-core';
import * as hegel from '@hegeldev/hegel';
import { expect, it } from 'vitest';

import {
	requiredAgentRemovalOutcomes,
	runAgentRemovalModel,
} from '#tool-host-core/workspace-authority/test-fixtures/agent-removal-hegel-model';
import { createVolatileAuthorityStore } from '#tool-host-core/workspace-authority/volatile-authority-store';
import { createWorkspaceAuthority } from '#tool-host-core/workspace-authority/workspace-authority';

it('M4 models admission, pending and completed unlink/disable, idempotency and intent conflicts', async () => {
	await hegel.testAsync(
		async (tc) => {
			const authority = createWorkspaceAuthority({
				store: createVolatileAuthorityStore(),
				clock: { nowMs: () => 1_700_000_000_000 },
				cap: 1024,
			});
			await runAgentRemovalModel(tc, authority);
		},
		{ testCases: 100, seed: 20261117, derandomize: true, database: hegel.Database.disabled },
	);
});

it('checks both agents at the end of each touched-agent history and reaches the removal outcomes', async (): Promise<void> => {
	const reached = new Set<(typeof requiredAgentRemovalOutcomes)[number]>();
	await hegel.testAsync(
		async (tc): Promise<void> => {
			const authority = createWorkspaceAuthority({
				store: createVolatileAuthorityStore(),
				clock: { nowMs: () => 1_700_000_000_000 },
				cap: 1024,
			});
			const membershipReadClients = new Set<string>();
			const removalReadClients = new Set<string>();
			function beginOperation(): void {
				membershipReadClients.clear();
				removalReadClients.clear();
			}
			const recordingAuthority: AgentManagementAuthority = {
				readMembership(clientId) {
					membershipReadClients.add(clientId);
					return authority.readMembership(clientId);
				},
				readAgentRemoval(clientId) {
					removalReadClients.add(clientId);
					return authority.readAgentRemoval(clientId);
				},
				setMembership(clientId, persona) {
					if (persona !== 'forbidden-reader') beginOperation();
					return authority.setMembership(clientId, persona);
				},
				beginAgentRemoval(clientId, requestId, intent) {
					beginOperation();
					return authority.beginAgentRemoval(clientId, requestId, intent);
				},
				completeAgentRemoval(clientId, requestId, operation) {
					beginOperation();
					return authority.completeAgentRemoval(clientId, requestId, operation);
				},
			};
			await runAgentRemovalModel(tc, recordingAuthority, {
				invariantCheckMode: 'touched-agent-and-final-all',
				markReached: (outcome): void => {
					reached.add(outcome);
				},
			});
			expect(membershipReadClients.size, 'membership readback after the last operation').toBe(2);
			expect(removalReadClients.size, 'removal readback after the last operation').toBe(2);
		},
		{ testCases: 25, seed: 20261117, derandomize: true, database: hegel.Database.disabled },
	);
	expect(requiredAgentRemovalOutcomes.filter((outcome) => !reached.has(outcome))).toEqual([]);
});
