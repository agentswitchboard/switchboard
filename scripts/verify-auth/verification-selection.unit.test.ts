import { expect, it } from 'vitest';

import { securityChecks } from '../../verification/security-checks';
import { resolveVerificationSelection } from './verification-cli';
import { decideTestRun, testReportSchema } from './verification-decisions';
import { flows as verificationFlows } from './verification-flows';
import { selectSecurityTests } from './verification-runner';

// The adopted coverage table, independent of the producer lists.
const journeys = ['passkey-sign-in', 'organizations', 'cli-sign-in', 'agents', 'machine-login'];
const controls = [
	'PQ-JWT-ALG',
	'PQ-INTROSPECT-REVOKED',
	'PQ-RETIRE-STATEMENT',
	'PQ-CLAIM-RETIRED-KEY',
	'V5',
	'F1',
	'V6-provider',
	'V6-outer',
	'B04',
	'HTTP09',
	'HTTP10',
	'HTTP11',
	'HTTP12',
	'HTTP13',
	'HTTP14',
	'HTTP15',
	'HTTP16',
	'stale-reply',
];

it('keeps the five baseline journeys as the default aggregate', (): void => {
	expect(
		resolveVerificationSelection({ journey: 'all', flows: undefined, checks: undefined }),
	).toEqual({ flows: journeys, checks: [] });
});

it('selects machine login alone without security checks', (): void => {
	expect(
		resolveVerificationSelection({ journey: 'machine-login', flows: undefined, checks: undefined }),
	).toEqual({ flows: ['machine-login'], checks: [] });
	const machine = verificationFlows.find(({ id }) => id === 'machine-login');
	expect(machine?.minimumCommit).toBe('005e13034db88501c9129538c32a8802b0cab616');
	expect(machine?.selections('node').flatMap(({ files }) => files)).toContain(
		'packages/sign-in-test-support/src/machine-refresh-resilience.hegel.host.e2e.test.ts',
	);
});

it.each(['node', 'cloudflare'] as const)(
	'selects People on %s with its own nine-case record-fault gate',
	(host): void => {
		expect(
			resolveVerificationSelection({ journey: 'people', flows: undefined, checks: undefined }),
		).toEqual({
			flows: ['people'],
			checks: [],
		});
		expect(
			resolveVerificationSelection({ journey: 'all', flows: 'people', checks: undefined }),
		).toEqual({ flows: ['people'], checks: [] });
		const people = verificationFlows.find(({ id }) => id === 'people');
		const selections = people?.selections(host) ?? [];
		expect(selections).toContainEqual({
			files: ['packages/sign-in-test-support/src/people-record-faults.host.e2e.test.ts'],
			pattern: 'people:',
			minimumPassed: 9,
		});
		const http = selections.find(({ files }) =>
			files.includes('packages/sign-in-test-support/src/people-request-limits.host.e2e.test.ts'),
		);
		expect(http?.allowedSkips).toEqual(
			host === 'node'
				? [
						'people: the service page real Miniflare binding refuses within 601 requests without a write, and another address still passes',
					]
				: [],
		);
		const browser = selections.find(({ files }) =>
			files.includes(
				'packages/sign-in-test-support/src/people-organization-browser.host.e2e.test.ts',
			),
		);
		expect(browser?.requiredNames?.filter((name) => name.endsWith(` on ${host}`))).toHaveLength(2);
		expect(browser?.requiredNames).toHaveLength(3);
	},
);

it('keeps all journeys for the approved journey-only aggregate and all checks for the security entry', (): void => {
	expect(
		resolveVerificationSelection({ journey: 'all', flows: undefined, checks: 'none' }),
	).toEqual({ flows: journeys, checks: [] });
	expect(
		resolveVerificationSelection({
			journey: 'security-checks',
			flows: undefined,
			checks: undefined,
		}),
	).toEqual({ flows: [], checks: controls });
	expect(
		resolveVerificationSelection({ journey: 'organizations', flows: undefined, checks: undefined }),
	).toEqual({ flows: ['organizations'], checks: [] });
});

it('rejects unknown, duplicated and empty selections before any target drive', (): void => {
	for (const flows of ['unknown', 'agents,agents', 'agents,'])
		expect(() => resolveVerificationSelection({ journey: 'all', flows, checks: 'none' })).toThrow();
	for (const checks of ['unknown', 'F1,F1', 'F1,'])
		expect(() => resolveVerificationSelection({ journey: 'all', flows: 'none', checks })).toThrow();
});

it('refuses duplicate first control observations across files when the second named observation is missing', (): void => {
	const check = securityChecks.find((candidate) => candidate.id === 'HTTP09');
	if (check === undefined) throw new Error('HTTP09 is required');
	const file = 'packages/sign-in-test-support/src/people-membership-lookup.host.e2e.test.ts';
	const title = 'people: lookup refuses member before a facts query and releases no subject fields';
	const report = testReportSchema.parse({
		success: false,
		numPassedTests: 0,
		numFailedTests: 2,
		numPendingTests: 0,
		numFailedTestSuites: 2,
		testResults: [
			file,
			'packages/sign-in-test-support/src/people-organization-list.host.e2e.test.ts',
		].map((name) => ({
			name,
			assertionResults: [
				{
					title,
					status: 'failed',
					failureMessages: [`AssertionError: expected 1 to be +0\n at /checkout/${file}:37:4`],
				},
			],
		})),
	});
	expect(
		decideTestRun({
			checkoutRoot: '/checkout',
			report,
			selection: selectSecurityTests(check),
			runtimeErrors: 0,
			process: { code: 1, signal: null, remaining: [] },
			expected: {
				failure: 'expected 1 to be +0',
				count: 2,
				location: { file, line: 37, column: 4 },
			},
		}).kind,
	).toBe('failed');
});

it.each(['node', 'cloudflare'] as const)('selects B04 on %s only', (host): void => {
	const check = securityChecks.find((candidate) => candidate.id === 'B04');
	if (check === undefined) throw new Error('B04 is required');
	const title = check.testNames[0];
	if (title === undefined) throw new Error('B04 has no case');
	const selection = selectSecurityTests(check, host);
	expect(selection.requiredNames).toEqual([`${title} on ${host}`]);
	const matches = new RegExp(selection.pattern ?? '', 'u');
	expect(matches.test(`${title} on ${host}`)).toBe(true);
	expect(matches.test(`${title} on ${host === 'node' ? 'cloudflare' : 'node'}`)).toBe(false);
});
