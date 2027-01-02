import * as hegel from '@hegeldev/hegel';
import * as generators from '@hegeldev/hegel/generators';
import { expect, it } from 'vitest';

import type { MachineWorkspaceAllowance, OrganizationMachineSummary } from './machine-list-schema';
import { buildMachineTopologyGraph, parseTopologyMachineNodeId } from './machine-topology-model';

function machine(
	enrollmentId: string,
	allowedWorkspaces: MachineWorkspaceAllowance[],
	overrides: Partial<OrganizationMachineSummary> = {},
): OrganizationMachineSummary {
	return {
		enrollmentId,
		machineId: 'host-' + enrollmentId,
		label: enrollmentId,
		enrollmentGeneration: 2,
		createdAtMillis: 0,
		updatedAtMillis: 1,
		state: 'active',
		presence: { kind: 'unknown' },
		allowedWorkspaces,
		...overrides,
	};
}
function active(workspaceId: string, workspaceName?: string): MachineWorkspaceAllowance {
	return { workspaceId, workspaceName, state: 'active', updatedAtMillis: 1 };
}

it('uses real names across machines before shortening IDs and centers the shorter columns', (): void => {
	const first = machine('one', [
		active('workspace-12345678'),
		active('w', 'Fallback'),
		active('workspace-87654321'),
	]);
	const second = machine('two', [
		active('workspace-12345678', '  Support  '),
		active('w', 'Later'),
	]);
	const input = {
		organizationName: '  North  ',
		machines: [second, first],
		selectedEnrollmentId: 'two',
		knownWorkspaces: [
			{ workspaceId: 'w', workspaceName: ' ' },
			{ workspaceId: 'w', workspaceName: '  Design  ' },
			{ workspaceId: 'w', workspaceName: 'Other' },
			{ workspaceId: 'unused', workspaceName: 'Design' },
		],
	};
	const graph = buildMachineTopologyGraph(input);
	expect(graph.nodes[0]).toMatchObject({
		title: 'North',
		subtitle: '2 active · 4 workspaces',
		x: 16,
		y: 192,
	});
	const workspaces = graph.nodes.filter((node) => node.kind === 'workspace');
	expect(workspaces.map((node) => node.title)).toEqual(
		['…87654321', 'Design', 'Design', 'Support'].toSorted((a, b) =>
			a.toLowerCase().localeCompare(b.toLowerCase()),
		),
	);
	expect(
		workspaces.filter((node) => node.title === 'Design').map((node) => node.workspaceId),
	).toEqual(['unused', 'w']);
	expect(workspaces.map((node) => [node.x, node.y])).toEqual([
		[290, 24],
		[290, 136],
		[290, 248],
		[290, 360],
	]);
	expect(workspaces.find((node) => node.workspaceId === 'unused')?.subtitle).toBe(
		'No active machines',
	);
	expect(workspaces.find((node) => node.title === 'Support')?.subtitle).toBe('2 machines');
	expect(
		graph.nodes
			.filter((node) => node.kind === 'machine')
			.map((node) => [node.x, node.y, node.selected, node.subtitle]),
	).toEqual([
		[564, 136, false, '3 workspaces · gen 2'],
		[564, 248, true, '2 workspaces · gen 2'],
	]);
});

it('keeps historical names, resolves withdrawals first on ties and encodes both edge endpoints', (): void => {
	const prior = active('history', 'History');
	const access = active('shared', 'Shared');
	const connected = machine(
		'c',
		[
			active('a:b'),
			prior,
			{ ...active('history'), updatedAtMillis: 2 },
			access,
			{ ...access, state: 'withdrawn' },
		],
		{ presence: { kind: 'connected', connectedSinceMillis: 0 } },
	);
	const offline = machine('b:c', [active('a')], {
		presence: { kind: 'offline', lastSeenAtMillis: null },
	});
	const retired = machine('retired', [active('a'), access], { state: 'revoked' });
	const graph = buildMachineTopologyGraph({
		organizationName: ' ',
		machines: [retired, offline, connected, { ...retired, enrollmentId: 'c' }],
	});
	expect(graph.nodes[0]).toMatchObject({
		title: 'Organization',
		subtitle: '2 active · 3 workspaces',
	});
	expect(graph.nodes.find((node) => node.workspaceId === 'history')?.title).toBe('History');
	expect(graph.nodes.find((node) => node.workspaceId === 'a')?.subtitle).toBe('1 machine');
	expect(graph.nodes.find((node) => node.enrollmentId === 'retired')).toMatchObject({
		statusLabel: 'Revoked',
		statusTone: 'destructive',
		statusDot: false,
		subtitle: 'Revoked · gen 2',
	});
	expect(graph.edges.filter((edge) => edge.kind === 'workspace-machine')).toHaveLength(3);
	expect(graph.edges).toContainEqual({
		id: 'edge:ws-machine:a%3Ab:c',
		kind: 'workspace-machine',
		source: 'workspace:a:b',
		target: 'machine:c',
		animated: true,
	});
	expect(graph.edges).toContainEqual({
		id: 'edge:ws-machine:a:b%3Ac',
		kind: 'workspace-machine',
		source: 'workspace:a',
		target: 'machine:b:c',
		animated: false,
	});
	expect(graph.edges).toContainEqual({
		id: 'edge:org-revoked:retired',
		kind: 'org-machine-revoked',
		source: 'org',
		target: 'machine:retired',
		animated: false,
	});
	for (const id of ['machine:', 'workspace:abc', 'org', 'prefix:machine:test'])
		expect(parseTopologyMachineNodeId(id)).toBeNull();
});

it('connects exactly the visible workspaces and distinct enrollments across overlapping pages', (): void => {
	let checked = 0;
	const observed = new Set<string>();
	hegel.test(
		(tc: hegel.TestCase): void => {
			const length = tc.draw(generators.integers({ minValue: 1, maxValue: 10 }));
			const machines = Array.from({ length }, (_, index: number): OrganizationMachineSummary => {
				const allowances = ['w', 'other', 'a:b']
					.filter(() => tc.draw(generators.booleans()))
					.map((id) => active(id));
				return machine('e:' + index, allowances, {
					state: tc.draw(generators.booleans()) ? 'revoked' : 'active',
				});
			});
			const input = {
				organizationName: 'Lab',
				machines: [...machines, ...machines],
				knownWorkspaces: [{ workspaceId: 'unused', workspaceName: 'Unused' }],
				includeUnmatchedCatalogWorkspaces: tc.draw(generators.booleans()),
			};
			const before = structuredClone(input);
			const graph = buildMachineTopologyGraph(input);
			expect(input).toStrictEqual(before);
			expect(
				buildMachineTopologyGraph({ ...input, machines: input.machines.toReversed() }),
			).toStrictEqual(graph);
			const ids = new Set(graph.nodes.map((node) => node.id));
			expect(ids.size).toBe(graph.nodes.length);
			expect(new Set(graph.edges.map((edge) => edge.id)).size).toBe(graph.edges.length);
			const targets = new Set<string>();
			for (const edge of graph.edges) {
				expect(ids.has(edge.source) && ids.has(edge.target)).toBe(true);
				targets.add(edge.target);
				observed.add(edge.kind);
			}
			expect(targets).toEqual(new Set([...ids].filter((id) => id !== 'org')));
			const expected = new Map<string, number>();
			if (input.includeUnmatchedCatalogWorkspaces) expected.set('unused', 0);
			for (const item of machines) {
				const rows = item.state === 'active' ? item.allowedWorkspaces : [];
				for (const { workspaceId } of rows)
					expected.set(workspaceId, (expected.get(workspaceId) ?? 0) + 1);
				const incoming = graph.edges.filter(
					(edge) => edge.target === 'machine:' + item.enrollmentId,
				);
				expect(incoming.map((edge) => edge.source).toSorted()).toEqual(
					rows.length === 0
						? ['org']
						: rows.map((row) => 'workspace:' + row.workspaceId).toSorted(),
				);
				if (item.state === 'revoked' && item.allowedWorkspaces.length > 0) observed.add('stale');
			}
			const workspaces = graph.nodes.filter((node) => node.kind === 'workspace');
			expect(workspaces).toHaveLength(expected.size);
			for (const [id, count] of expected) {
				expect(workspaces.find((node) => node.workspaceId === id)?.subtitle).toBe(
					count === 0 ? 'No active machines' : count === 1 ? '1 machine' : `${count} machines`,
				);
			}
			if (expected.size === 0) observed.add('collapsed');
			const nodes = graph.nodes.filter((node) => node.kind === 'machine');
			const expectedOrder = ['active', 'revoked'].flatMap((state: string): string[] =>
				machines
					.filter((item) => item.state === state)
					.map((item) => item.enrollmentId)
					.toSorted((left: string, right: string): number => left.localeCompare(right)),
			);
			expect(nodes.map((node) => parseTopologyMachineNodeId(node.id))).toEqual(expectedOrder);
			for (const node of nodes) expect(node.x).toBe(expected.size === 0 ? 290 : 564);
			checked += 1;
		},
		{ derandomize: true, testCases: 200, database: hegel.Database.disabled },
	);
	expect(checked).toBe(200);
	expect(observed).toEqual(
		new Set([
			'org-workspace',
			'org-machine-revoked',
			'org-machine-unassigned',
			'workspace-machine',
			'stale',
			'collapsed',
		]),
	);
});
