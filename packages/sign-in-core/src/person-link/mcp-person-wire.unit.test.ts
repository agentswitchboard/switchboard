import { expect, it } from 'vitest';

import { mcpPersonCalls } from '#sign-in-core/person-link/mcp-person-wire';

const { answer, body } = mcpPersonCalls.mcpPerson;
const id = '019a3dce-2000-7000-8000-000000000001';
const time = '2026-12-27T10:00:00Z';

it('reads a tool approval card and refuses one with a field Central does not send', () => {
	const approval = {
		approvalId: id,
		operationId: id,
		workspaceId: id,
		caller: { kind: 'machineSession', centralSessionId: id, machineId: id, routerRunId: null },
		attachmentId: id,
		alias: 'linear_eu',
		toolName: 'create_issue',
		accountId: null,
		intentDigest: 'digest',
		requiredApproverPersonId: null,
		state: 'pending',
		resolutionReason: null,
		decidedByPersonId: null,
		decidedAt: null,
		consumedAt: null,
		expiresAt: time,
		createdAt: time,
	};
	const reply = { result: 'approval', approval };
	expect(answer.parse(reply)).toStrictEqual(reply);
	expect(answer.safeParse({ ...reply, approval: { ...approval, extra: 1 } }).success).toBe(false);
});

it('sends only operations, aliases and offsets that Central reads', () => {
	const read = { operation: 'readMcpToolArguments', approvalId: id, fromByte: 0 };
	const attach = {
		operation: 'attachConnector',
		operationId: id,
		workspaceId: id,
		connectorId: id,
		binding: { kind: 'noAuth' },
		alias: 'linear',
		workspaceManagerCeiling: 'ask',
		subjectPolicy: 'ownerOnly',
		loadingMode: 'indirect',
	};
	expect(body.parse(read)).toStrictEqual(read);
	expect(body.parse(attach)).toStrictEqual(attach);
	for (const refused of [
		{ ...read, fromByte: -1 },
		{ ...read, operation: 'eraseEverything' },
		{ ...attach, alias: 'linear__eu' },
		{ ...attach, alias: 'linear_' },
		{ ...attach, alias: 'Linear' },
	])
		expect(body.safeParse(refused).success).toBe(false);
});
