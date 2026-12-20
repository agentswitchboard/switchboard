/// <reference types="node" />
import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const ciWorkflowPath = '.github/workflows/ci.yml';
const nightlyWorkflowPath = '.github/workflows/nightly-node-parity.yml';
const requiredCiLanes = ['validation', 'e2e-host', 'e2e-host-node-parity'] as const;

async function readRepositoryFile(relativePath: string): Promise<string> {
	return await readFile(path.join(process.cwd(), relativePath), 'utf8');
}

function sliceJobSection(workflow: string, jobId: string, nextJobId?: string): string {
	const startMarker = `  ${jobId}:\n`;
	const startIndex = workflow.indexOf(startMarker);
	expect(startIndex, `missing job section ${jobId}`).toBeGreaterThan(-1);
	if (nextJobId === undefined) {
		return workflow.slice(startIndex);
	}
	const endMarker = `  ${nextJobId}:\n`;
	const endIndex = workflow.indexOf(endMarker, startIndex);
	expect(endIndex, `missing next job section ${nextJobId}`).toBeGreaterThan(startIndex);
	return workflow.slice(startIndex, endIndex);
}

function parseTopLevelJobIds(workflow: string): readonly string[] {
	const jobsIndex = workflow.indexOf('\njobs:\n');
	expect(jobsIndex, 'missing jobs block').toBeGreaterThan(-1);
	const jobsSection = workflow.slice(jobsIndex + '\njobs:\n'.length);
	return [...jobsSection.matchAll(/^  ([a-z0-9-]+):$/gmu)]
		.map((match) => match[1])
		.filter((jobId): jobId is string => jobId !== undefined);
}

function extractMatrixKeys(hostSection: string): readonly string[] {
	const matrixStart = hostSection.indexOf('      matrix:\n');
	expect(matrixStart, 'missing matrix block').toBeGreaterThan(-1);
	const afterMatrix = hostSection.slice(matrixStart + '      matrix:\n'.length);
	const keys: string[] = [];
	for (const line of afterMatrix.split('\n')) {
		if (line.trim().length === 0) {
			continue;
		}
		if (!line.startsWith('        ')) {
			break;
		}
		const keyMatch = /^        ([a-zA-Z0-9_-]+):/u.exec(line);
		if (keyMatch?.[1] !== undefined) {
			keys.push(keyMatch[1]);
		}
	}
	return keys;
}

function parseE2eMatrixShards(hostSection: string): readonly number[] {
	const match = /^        shard:\s*\[([^\]]+)\]/mu.exec(hostSection);
	expect(match, 'missing matrix.shard list').not.toBeNull();
	const rawList = match?.[1] ?? '';
	return rawList.split(',').map((item) => Number(item.trim()));
}

function extractStepBlocks(jobSection: string): readonly string[] {
	const stepsIndex = jobSection.indexOf('    steps:\n');
	expect(stepsIndex, 'missing steps block').toBeGreaterThan(-1);
	const stepsBody = jobSection.slice(stepsIndex + '    steps:\n'.length);
	const blocks: string[] = [];
	let currentLines: string[] = [];

	for (const line of stepsBody.split('\n')) {
		if (line.startsWith('      - ')) {
			if (currentLines.length > 0) {
				blocks.push(currentLines.join('\n'));
			}
			currentLines = [line];
		} else if (currentLines.length > 0) {
			currentLines.push(line);
		}
	}
	if (currentLines.length > 0) {
		blocks.push(currentLines.join('\n'));
	}
	return blocks;
}

function assertNoConditionalWaitSteps(jobSection: string, jobId: string): void {
	const waitSteps = extractStepBlocks(jobSection).filter((block) =>
		/^      - wait(?:-all)?:/u.test(block),
	);
	expect(waitSteps.length, `${jobId} must contain explicit wait steps`).toBeGreaterThan(0);
	for (const waitStep of waitSteps) {
		expect(waitStep, `${jobId} wait step must not carry an if condition`).not.toMatch(/^\s+if:/mu);
	}
}

function requireNamedStep(jobSection: string, name: string): string {
	const step = extractStepBlocks(jobSection).find((block) =>
		block.startsWith(`      - name: ${name}\n`),
	);
	if (step === undefined) throw new Error(`Missing workflow step: ${name}`);
	return step;
}

function assertNodeE2eWaitSteps(jobSection: string, jobId: string): void {
	assertNoConditionalWaitSteps(jobSection, jobId);
	const waitSteps = extractStepBlocks(jobSection).flatMap((block) => {
		const match = /^      - wait: (.+)$/mu.exec(block);
		return match?.[1] === undefined ? [] : [match[1]];
	});
	expect(waitSteps).toEqual(['restore-chromium', 'chromium']);
}

function assertArtifactStep(
	jobSection: string,
	props: {
		readonly name: string;
		readonly condition: string;
		readonly artifact: string;
		readonly path: string;
	},
): void {
	const step = requireNamedStep(jobSection, props.name);
	expect(step).toMatch(/^        uses: actions\/upload-artifact@/mu);
	expect(step).toContain(`\n        if: ${props.condition}\n`);
	expect(step).toContain(`\n          name: ${props.artifact}\n`);
	expect(step).toContain(`\n          path: ${props.path}\n`);
}

function extractRunBlockScript(jobSection: string, yamlStyle: '|' | '>-' = '|'): string {
	const marker = `        run: ${yamlStyle}\n`;
	const startIndex = jobSection.indexOf(marker);
	expect(startIndex, `missing run: ${yamlStyle} block`).toBeGreaterThan(-1);
	const body = jobSection.slice(startIndex + marker.length);
	const lines: string[] = [];
	for (const line of body.split('\n')) {
		if (line.length === 0) {
			continue;
		}
		if (!line.startsWith('          ')) {
			break;
		}
		lines.push(line.slice('          '.length));
	}
	return lines.join('\n');
}

function evaluateCheckGateResults(
	aggregateSection: string,
	laneResults: Readonly<Record<string, string>>,
): boolean {
	const resultsBlockMatch = /results=\(([\s\S]*?)\n\s+\)/u.exec(aggregateSection);
	expect(resultsBlockMatch, 'missing results array in check job').not.toBeNull();
	const rawEntries = [
		...(resultsBlockMatch?.[1] ?? '').matchAll(/"([a-z0-9-]+)=\$\{([A-Z0-9_]+)\}"/gu),
	];
	expect(rawEntries.map(([, laneName]) => laneName)).toEqual(requiredCiLanes);

	// Pin the exact extracted Bash script body so no syntax, quoting, or exit-status drift can slip in.
	expect(extractRunBlockScript(aggregateSection)).toBe(
		[
			'set -euo pipefail',
			'results=(',
			'  "validation=${VALIDATION_RESULT}"',
			'  "e2e-host=${E2E_HOST_RESULT}"',
			'  "e2e-host-node-parity=${E2E_HOST_NODE_PARITY_RESULT}"',
			')',
			'printf \'%s\\n\' "${results[@]}"',
			'for result in "${results[@]}"; do',
			'  if [[ "${result##*=}" != success ]]; then',
			'    echo "CI lane did not pass: ${result}" >&2',
			'    exit 1',
			'  fi',
			'done',
		].join('\n'),
	);

	for (const [, laneName, envVarName] of rawEntries) {
		if (laneName === undefined || envVarName === undefined) {
			return false;
		}
		expect(aggregateSection).toContain(`${envVarName}: \${{ needs.${laneName}.result }}`);
		if (laneResults[laneName] !== 'success') {
			return false;
		}
	}
	return true;
}

describe('Switchboard CI workflow topology', () => {
	it('cancels superseded PR runs without evicting pending or running pushes to main', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		expect(workflow.match(/branches: \[main\]/gu)).toHaveLength(2);
		expect(workflow).toContain('concurrency:');
		expect(workflow).toContain(
			"group: ${{ github.event_name == 'pull_request' && format('ci-pr-{0}', github.event.pull_request.number) || format('ci-push-{0}-{1}', github.ref, github.run_id) }}",
		);
		expect(workflow).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
	});

	it('runs a single validation job using an unconditional step-level background/wait/wait-all DAG', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		expect(workflow).not.toMatch(/^\s+validation-(?:static|unit|integration):/mu);
		const validation = sliceJobSection(workflow, 'validation', 'e2e-host');

		expect(validation).toContain('name: Validation');
		expect(validation).toContain('timeout-minutes: 15');
		expect(validation).toContain('uses: ./.github/actions/setup-agent-vm');
		expect(validation).toContain("build: 'false'");
		expect(validation).toContain('uses: ./.github/actions/setup-python-workspace');

		for (const command of [
			'pnpm check',
			'pnpm test:unit',
			'pnpm test:integration',
			'pnpm python:test:host',
		]) {
			expect(validation).toContain(`run: ${command}`);
		}

		// Step-level DAG ordering:
		// setup-python (bg) || setup-agent-vm -> wait: setup-python
		// -> python-tests (bg) || pnpm check -> wait: python-tests
		// -> integration-tests (bg) || pnpm test:unit -> wait-all:
		const setupPython = validation.indexOf('      - name: Set up Python workspace');
		const setupNode = validation.indexOf('      - name: Set up Node workspace');
		const waitSetupPython = validation.indexOf('      - wait: setup-python');
		const pythonTests = validation.indexOf('      - name: Host Python tests');
		const qualityChecks = validation.indexOf('      - name: Quality checks');
		const waitPythonTests = validation.indexOf('      - wait: python-tests');
		const integrationTests = validation.indexOf('      - name: Integration tests');
		const unitTests = validation.indexOf('      - name: Unit tests');
		const waitAll = validation.indexOf('      - wait-all:');

		expect(setupPython).toBeGreaterThan(-1);
		expect(setupNode).toBeGreaterThan(setupPython);
		expect(waitSetupPython).toBeGreaterThan(setupNode);
		expect(pythonTests).toBeGreaterThan(waitSetupPython);
		expect(qualityChecks).toBeGreaterThan(pythonTests);
		expect(waitPythonTests).toBeGreaterThan(qualityChecks);
		expect(integrationTests).toBeGreaterThan(waitPythonTests);
		expect(unitTests).toBeGreaterThan(integrationTests);
		expect(waitAll).toBeGreaterThan(unitTests);

		expect(validation).toContain('        id: setup-python\n        background: true');
		expect(validation).toContain('        id: python-tests\n        background: true');
		expect(validation).toContain('        id: integration-tests\n        background: true');
		assertNoConditionalWaitSteps(validation, 'validation');
		expect(validation).not.toMatch(/continue-on-error|--exclude|--retry/u);
	});

	it('shards e2e-host across 3 runners on a single shard matrix axis with unconditional wait steps', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		const host = sliceJobSection(workflow, 'e2e-host', 'e2e-host-node-parity');

		expect(host).toContain('name: E2E (host ${{ matrix.shard }}/3)');
		expect(host).toContain('timeout-minutes: 35');
		expect(host).toContain('fail-fast: false');
		expect(extractMatrixKeys(host)).toEqual(['shard']);
		expect(parseE2eMatrixShards(host)).toEqual([1, 2, 3]);
		expect(host).not.toMatch(/host-docker|vm-mediation/u);
		expect(host).not.toMatch(/^\s+SIGN_IN_TEST_HOST:/mu);
		expect(host).toContain('uses: ./.github/actions/setup-agent-vm');
		expect(host).not.toContain('setup-system-packages');
		expect(host).not.toContain('uses: ./.github/actions/setup-python-workspace');
		expect(host).not.toContain('native-browser-click.host.e2e.test.ts');

		// Step-level DAG ordering:
		// restore-chromium (bg) || setup-agent-vm -> wait: restore-chromium
		// -> chromium (bg) || (restore-build -> conditional pnpm build) -> wait: chromium -> playwright --version -> Run E2E shard
		const restoreChromium = host.indexOf('      - name: Restore Chromium');
		const setupNode = host.indexOf('      - name: Set up Node workspace');
		const waitRestoreChromium = host.indexOf('      - wait: restore-chromium');
		const chromiumInstall = host.indexOf('      - name: Install Chromium for Playwright');
		const restoreBuild = host.indexOf('      - name: Restore workspace build');
		const buildWorkspace = host.indexOf('      - name: Build workspace');
		const waitChromium = host.indexOf('      - wait: chromium');
		const recordVersion = host.indexOf('      - name: Record browser version');
		const runShard = host.indexOf('      - name: Run E2E shard');

		expect(restoreChromium).toBeGreaterThan(-1);
		expect(setupNode).toBeGreaterThan(restoreChromium);
		expect(waitRestoreChromium).toBeGreaterThan(setupNode);
		expect(chromiumInstall).toBeGreaterThan(waitRestoreChromium);
		expect(restoreBuild).toBeGreaterThan(chromiumInstall);
		expect(buildWorkspace).toBeGreaterThan(restoreBuild);
		expect(waitChromium).toBeGreaterThan(buildWorkspace);
		expect(recordVersion).toBeGreaterThan(waitChromium);
		expect(runShard).toBeGreaterThan(recordVersion);

		const stepBlocks = extractStepBlocks(host);
		const restoreBuildBlock = stepBlocks.find((block) =>
			block.startsWith('      - name: Restore workspace build\n'),
		);
		expect(restoreBuildBlock, 'missing Restore workspace build step').toBeDefined();
		expect(restoreBuildBlock).toContain('        id: restore-build');
		expect(restoreBuildBlock).toContain(
			'        uses: actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830 # v4',
		);
		expect(restoreBuildBlock).toContain('packages/*/dist');
		expect(restoreBuildBlock).toContain('packages/oauth-approval-ui/__generated__');
		expect(restoreBuildBlock).toContain('packages/sign-in-core/__generated__');
		expect(restoreBuildBlock).toContain(
			"          key: ${{ runner.os }}-node24.7.0-workspace-build-${{ hashFiles('package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', 'tsconfig*.json', 'packages/**', '!packages/**/node_modules/**') }}",
		);
		expect(restoreBuildBlock).not.toContain('restore-keys:');

		const buildWorkspaceBlock = stepBlocks.find((block) =>
			block.startsWith('      - name: Build workspace\n'),
		);
		expect(buildWorkspaceBlock, 'missing Build workspace step').toBeDefined();
		expect(buildWorkspaceBlock).toContain("if: steps.restore-build.outputs.cache-hit != 'true'");
		expect(buildWorkspaceBlock).toContain('run: pnpm build');

		expect(host).toContain('        id: restore-chromium\n        background: true');
		expect(host).toContain('        id: chromium\n        background: true');
		assertNoConditionalWaitSteps(host, 'e2e-host');
		expect(host).toContain(
			'pnpm --filter ./packages/sign-in-test-support exec playwright install --with-deps --only-shell chromium',
		);
		expect(host).toContain(
			'pnpm --filter ./packages/sign-in-test-support exec playwright --version',
		);
		expect(host).toContain(
			'pnpm exec vitest run --config vitest.config.ts --project e2e-host\n          --shard=${{ matrix.shard }}/3',
		);
		expect(host).toContain('--reporter=default --reporter=json');
		expect(host).toContain(
			'--outputFile.json=${{ runner.temp }}/e2e-host-shard-${{ matrix.shard }}.json',
		);
		expect(host).toContain('name: e2e-host-timings-${{ matrix.shard }}');
		expect(host).toContain('retention-days: 14');
		expect(host).toContain('name: sign-in-browser-failures-${{ matrix.shard }}');
		expect(host).not.toMatch(/continue-on-error|--exclude|--retry/u);

		// Confirm the deleted composite action no longer exists on disk.
		await expect(
			access(path.join(process.cwd(), '.github/actions/setup-system-packages/action.yml')),
		).rejects.toThrow();
		expect(workflow).not.toContain('setup-system-packages');
	});

	it('keeps the PR topology at six jobs with one focused Node parity lane', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		const jobIds = parseTopLevelJobIds(workflow);
		expect(jobIds).toEqual([...requiredCiLanes, 'check']);

		const host = sliceJobSection(workflow, 'e2e-host', 'e2e-host-node-parity');
		expect(extractMatrixKeys(host)).toEqual(['shard']);
		const shardCount = parseE2eMatrixShards(host).length;
		const totalContainers = jobIds.length - 1 + shardCount;
		expect(shardCount).toBe(3);
		expect(totalContainers).toBe(6);
		for (const [jobId, nextJobId] of [
			['validation', 'e2e-host'],
			['e2e-host-node-parity', 'check'],
			['check', undefined],
		] as const) {
			expect(sliceJobSection(workflow, jobId, nextJobId)).not.toMatch(/^      matrix:/mu);
		}
	});

	it('runs the five focused Node/SQLite host suites with unconditional waits and scoped artifacts', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		const node = sliceJobSection(workflow, 'e2e-host-node-parity', 'check');
		const run = requireNamedStep(node, 'Run focused Node/SQLite parity E2E');
		const browserComponents = requireNamedStep(node, 'Browser component tests');
		expect(browserComponents).toContain('\n        run: pnpm test:browser');
		expect(node.indexOf('      - name: Browser component tests')).toBeGreaterThan(
			node.indexOf('      - name: Record browser version'),
		);
		expect(node.indexOf('      - name: Browser component tests')).toBeLessThan(
			node.indexOf('      - name: Run focused Node/SQLite parity E2E'),
		);
		expect(node).toContain('    name: E2E (node parity)');
		expect(node).not.toMatch(/continue-on-error/u);
		expect(run).toContain("\n          SIGN_IN_TEST_HOST: 'node'\n");
		expect(extractRunBlockScript(run, '>-').split('\n')).toEqual([
			'pnpm exec vitest run --config vitest.config.ts --project e2e-host',
			'packages/sign-in-test-support/src/machine-refresh-resilience.host.e2e.test.ts',
			'packages/sign-in-test-support/src/people-record-faults.host.e2e.test.ts',
			'packages/sign-in-test-support/src/people-passkey-sign-in.host.e2e.test.ts',
			'packages/sign-in-test-support/src/management-boundaries.host.e2e.test.ts',
			'packages/sign-in-test-support/src/workspace-member-candidate.host.e2e.test.ts',
			'packages/sign-in-host-node/src/self-hosted-node-stack-smoke.host.e2e.test.ts',
			'--reporter=default --reporter=json',
			'--outputFile.json=${{ runner.temp }}/e2e-host-node-parity.json',
		]);
		assertNodeE2eWaitSteps(node, 'e2e-host-node-parity');
		assertArtifactStep(node, {
			name: 'Upload node parity timing report',
			condition: 'always()',
			artifact: 'e2e-host-node-parity-timings',
			path: '${{ runner.temp }}/e2e-host-node-parity.json',
		});
		assertArtifactStep(node, {
			name: 'Upload browser failure summaries',
			condition: 'failure()',
			artifact: 'sign-in-browser-failures-node-parity',
			path: '${{ runner.temp }}/switchboard-browser-failures/*.txt',
		});
	});

	it('requires all three CI lanes to succeed and rejects failure, cancelled, or skipped', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		const aggregate = sliceJobSection(workflow, 'check');

		expect(aggregate).toContain('name: check');
		expect(aggregate).toContain('if: always()');
		expect(aggregate).toContain('timeout-minutes: 5');
		const needs = /^    needs:\n((?:      - [a-z0-9-]+\n)+)/mu.exec(aggregate);
		expect(
			needs?.[1]
				?.trimEnd()
				.split('\n')
				.map((line) => line.slice('      - '.length)),
		).toEqual(requiredCiLanes);
		expect(aggregate).not.toMatch(/continue-on-error/u);
		expect(workflow).not.toMatch(/e2e-image-cache:|e2e-vm:|python:test:hermes|test:e2e:inventory/u);

		const outcomes = ['success', 'failure', 'cancelled', 'skipped'] as const;
		for (const validationOutcome of outcomes) {
			for (const hostOutcome of outcomes) {
				for (const nodeOutcome of outcomes) {
					const passed = evaluateCheckGateResults(aggregate, {
						validation: validationOutcome,
						'e2e-host': hostOutcome,
						'e2e-host-node-parity': nodeOutcome,
					});
					expect(passed).toBe(
						validationOutcome === 'success' &&
							hostOutcome === 'success' &&
							nodeOutcome === 'success',
					);
				}
			}
		}
	});

	it('runs the full Node/SQLite host matrix at 07:00 UTC daily and on demand', async () => {
		const workflow = await readRepositoryFile(nightlyWorkflowPath);
		expect(workflow).toMatch(
			/^on:\n  schedule:\n    - cron: '0 7 \* \* \*'\n  workflow_dispatch:\n\n/mu,
		);
		expect(workflow).toMatch(
			/^concurrency:\n  group: nightly-node-parity\n  cancel-in-progress: false\n/mu,
		);
		expect(parseTopLevelJobIds(workflow)).toEqual(['e2e-host-node']);
		const node = sliceJobSection(workflow, 'e2e-host-node');
		expect(node).toContain('    name: E2E (node ${{ matrix.shard }}/3)');
		expect(node).toContain('      fail-fast: false');
		expect(extractMatrixKeys(node)).toEqual(['shard']);
		expect(parseE2eMatrixShards(node)).toEqual([1, 2, 3]);
		const run = requireNamedStep(node, 'Run Node/SQLite E2E shard');
		expect(run).toContain("\n          SIGN_IN_TEST_HOST: 'node'\n");
		expect(extractRunBlockScript(run, '>-').split('\n')).toEqual([
			'pnpm exec vitest run --config vitest.config.ts --project e2e-host',
			'--shard=${{ matrix.shard }}/3',
			'--reporter=default --reporter=json',
			'--outputFile.json=${{ runner.temp }}/e2e-host-node-shard-${{ matrix.shard }}.json',
		]);
		const joined = requireNamedStep(node, 'Verify joined self-hosted staging');
		expect(joined).toContain("if: matrix.shard == 1 && env.SIGN_IN_PAIR_CENTRAL_BIN != ''");
		expect(joined).toContain('run: pnpm verify:self-hosted:staging');
		assertNodeE2eWaitSteps(node, 'e2e-host-node');
		assertArtifactStep(node, {
			name: 'Upload shard timing report',
			condition: 'always()',
			artifact: 'e2e-host-node-timings-${{ matrix.shard }}',
			path: '${{ runner.temp }}/e2e-host-node-shard-${{ matrix.shard }}.json',
		});
		assertArtifactStep(node, {
			name: 'Upload browser failure summaries',
			condition: 'failure()',
			artifact: 'sign-in-browser-failures-node-${{ matrix.shard }}',
			path: '${{ runner.temp }}/switchboard-browser-failures/*.txt',
		});
	});

	it('retains no release workflow, privileged permissions or publishing step', async () => {
		// Arrange
		const workflowDirectory = path.join(process.cwd(), '.github/workflows');
		const workflowFiles = await readdir(workflowDirectory);

		// Act / Assert: inspect every retained workflow, including future additions.
		expect(workflowFiles).not.toContain('release.yml');
		expect(workflowFiles).not.toContain('release.yaml');
		const workflows = await Promise.all(
			workflowFiles
				.filter((fileName) => /\.ya?ml$/u.test(fileName))
				.map(async (fileName): Promise<string> =>
					readRepositoryFile(`.github/workflows/${fileName}`),
				),
		);
		expect(workflows.length).toBeGreaterThan(0);
		for (const workflow of workflows) {
			expect(workflow).not.toMatch(/\b(?:id-token|contents):\s*write\b/u);
			expect(workflow).not.toMatch(/\bpublish(?:ing)?\b|(?:uses|run):[^\n]*release/iu);
		}
	});
});
