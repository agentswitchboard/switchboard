import { mcpPortalTokenAnswerSchema } from '@agent-collaboration/sign-in-core';
import { expect, it } from 'vitest';

import { useControlledSignInClock } from '#sign-in-test-support/test-fixtures/controlled-node-test-clock';
import { setupFleetCli } from '#sign-in-test-support/test-fixtures/fleet-cli-fixture';
import { setupMachineSessionMint } from '#sign-in-test-support/test-fixtures/machine-session-mint';
import {
	mintPortalCaller,
	mintConnectGrant,
} from '#sign-in-test-support/test-fixtures/mcp-portal-mint';

import {
	startPortalFixture,
	workspaceId,
	name,
	host,
	material,
} from '../../tool-host-node/src/test-fixtures/mcp-portal-node.js';
import { armedDispatchFor } from '../../tool-vault-core/src/vault-portal-dispatch-test-fixture.js';
import {
	accountLinear,
	syntheticUuidV7,
} from '../../tool-vault-core/src/vault-store-test-fixture.js';

useControlledSignInClock();

it('uses live Sign-in keys, unlocks only armed calls and finishes approval over SSE past JWT expiry', async ({
	onTestFinished,
}) => {
	const fixture = await setupFleetCli();
	onTestFinished(async () => fixture.harness.close());
	fixture.harness.centralProvisioning.replyWith('provisioned');
	const { issuer, organizationId: orgId } = fixture.target;
	const { token, expiresAt } = await mintPortalCaller(fixture, workspaceId);
	const { grantToken } = await mintConnectGrant(fixture, workspaceId);
	const { central, upstream, keyReads, call, nowMs } = await startPortalFixture({
		issuer,
		orgId,
		expiresAt,
		nowMs: fixture.io.now(),
		cleanup: onTestFinished,
	});
	const refused = async (bearer: string, workspace = workspaceId): Promise<void> => {
		const before = central.requests.length;
		const answers = await Promise.all(
			['tools/list', 'tools/call'].map(async (method) => call(bearer, method, workspace)),
		);
		for (const text of answers) {
			expect(text).toContain('unauthenticated');
			expect(text).not.toContain(bearer);
		}
		expect(central.requests).toHaveLength(before);
	};
	await refused('pcv2.synthetic');
	expect(keyReads()).toBe(0);
	const forged = token.replace(/[.](.)(?=[^.]+$)/u, (_match, first: string) =>
		first === 'a' ? '.b' : '.a',
	);
	await refused(forged);
	await refused(grantToken);
	await refused(token, syntheticUuidV7(42));
	expect(upstream.requests).toHaveLength(0);
	const attachmentId = syntheticUuidV7(17);
	central.listResponder = () => ({
		result: 'tools',
		tools: [
			{
				exposedName: name,
				attachmentId,
				toolName: 'create_issue',
				inputSchema: { type: 'object' },
				loadingMode: 'direct',
			},
		],
	});
	expect(await call(token, 'tools/list')).toContain(name);
	expect(keyReads()).toBeGreaterThan(0);
	const armedDeadline = (): string => new Date(nowMs() + 60_000).toISOString();
	const arm = async (id: number): ReturnType<typeof armedDispatchFor> =>
		armedDispatchFor(
			{
				workspaceId,
				attachmentId,
				accountId: accountLinear,
				accountGeneration: 1,
				connectorUrl: `https://${host}/mcp`,
				toolName: 'create_issue',
				canonicalArguments: { title: 'Bug' },
				backendKind: 'remote_mcp',
			},
			{
				orgId,
				operationId: syntheticUuidV7(id),
				dispatchLeaseId: syntheticUuidV7(id + 100),
				armedDeadline: armedDeadline(),
				allowedHosts: [host],
			},
		);
	const allow = await arm(18);
	central.startResponder = () => allow;
	expect(await call(token, 'tools/call')).toContain('created LIN-7');
	const approved = await arm(19);
	const operationId = approved.dispatch.operationId;
	const expires = new Date(nowMs() + 600000).toISOString();
	central.startResponder = () => ({
		result: 'pending',
		operationId,
		approvalId: syntheticUuidV7(20),
		centralPollToken: 'private-poll',
		expiresAt: expires,
	});
	// The approval wait advances the clock before Central arms this poll.
	central.pollResponder = () => ({
		...approved,
		dispatch: { ...approved.dispatch, armedDeadline: armedDeadline() },
	});
	const events = await call(token, 'tools/call');
	expect(events).toContain('notifications/progress');
	expect(events).toContain('created LIN-7');
	expect(events).not.toContain('private-poll');
	expect(events).not.toContain('pcv2.');
	expect(events).not.toContain(material.accessToken);
	expect(nowMs()).toBeGreaterThan(expiresAt * 1000);
	await refused(token);
	expect(central.requests.map((r) => r.body.call.operation)).toEqual([
		'listTools',
		'evaluateAndStart',
		'settleOperation',
		'evaluateAndStart',
		'pollDecision',
		'settleOperation',
	]);
	for (const request of central.requests) {
		expect(request.entry).toBe('private-mcp-portal');
		expect(request.path).toBe('/internal/mcp-portal');
		expect(request.body.organizationId).toBe(orgId);
		const operation = request.body.call;
		if (operation.operation === 'listTools' || operation.operation === 'evaluateAndStart')
			expect(operation.callerToken === token).toBe(true);
		if (operation.operation === 'pollDecision')
			expect(operation).toEqual({
				operation: 'pollDecision',
				operationId,
				centralPollToken: 'private-poll',
			});
		if (operation.operation === 'settleOperation') expect(operation.outcome.kind).toBe('completed');
	}
	expect(upstream.requests.map((r) => r.authorization)).toEqual([
		'Bearer synthetic-upstream-token',
		'Bearer synthetic-upstream-token',
	]);
});

it('admits a machine session token through the same Portal check and hands it to central', async ({
	onTestFinished,
}) => {
	const machines = await setupMachineSessionMint();
	onTestFinished(async () => machines.harness.close());
	const machine = await machines.enroll();
	const answer = await machines.mint(machine, { workspaceId });
	expect(answer.status).toBe(200);
	const { token, expiresAt } = mcpPortalTokenAnswerSchema.parse(answer.body);
	const { central, call } = await startPortalFixture({
		issuer: machines.harness.issuer,
		orgId: machines.organizationId,
		expiresAt,
		nowMs: machines.now(),
		cleanup: onTestFinished,
	});
	central.listResponder = () => ({ result: 'tools', tools: [] });
	// The machine's own access token opens no connector, and the token no other workspace.
	expect(await call(machine.accessToken, 'tools/list')).toContain('unauthenticated');
	expect(await call(token, 'tools/list', syntheticUuidV7(42))).toContain('unauthenticated');
	expect(central.requests).toHaveLength(0);
	expect(await call(token, 'tools/list')).toContain('"tools":[]');
	expect(central.requests.map(({ body }) => body)).toEqual([
		{
			organizationId: machines.organizationId,
			call: { operation: 'listTools', callerToken: token, workspaceId },
		},
	]);
});
