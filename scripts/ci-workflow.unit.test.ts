/// <reference types="node" />
import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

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

function parseE2eMatrixShards(hostSection: string): readonly number[] {
	const match = /^\s+shard:\s*\[([^\]]+)\]/mu.exec(hostSection);
	expect(match, 'missing matrix.shard list').not.toBeNull();
	const rawList = match?.[1] ?? '';
	return rawList
		.split(',')
		.map((item) => Number(item.trim()))
		.filter((value) => Number.isInteger(value));
}

describe('Switchboard CI workflow topology', () => {
	it('cancels superseded PR runs without cancelling pushes to main', async () => {
		const workflow = await readRepositoryFile('.github/workflows/ci.yml');
		expect(workflow.match(/branches: \[main\]/gu)).toHaveLength(2);
		expect(workflow).toContain('concurrency:');
		expect(workflow).toContain('group: ci-${{ github.event.pull_request.number || github.ref }}');
		expect(workflow).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
	});

	it('runs a single validation job using a step-level background/wait/wait-all DAG', async () => {
		const workflow = await readRepositoryFile('.github/workflows/ci.yml');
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
		expect(validation).not.toMatch(/continue-on-error|--exclude|--retry/u);
	});

	it('shards e2e-host across 3 runners with step-level background/wait DAG and per-shard artifacts', async () => {
		const workflow = await readRepositoryFile('.github/workflows/ci.yml');
		const host = sliceJobSection(workflow, 'e2e-host', 'check');

		expect(host).toContain('name: E2E (host ${{ matrix.shard }}/3)');
		expect(host).toContain('timeout-minutes: 35');
		expect(host).toContain('fail-fast: false');
		expect(parseE2eMatrixShards(host)).toEqual([1, 2, 3]);
		expect(host).not.toMatch(/host-docker|vm-mediation/u);
		expect(host).toContain('uses: ./.github/actions/setup-agent-vm');
		expect(host).not.toContain('setup-system-packages');
		expect(host).not.toContain('uses: ./.github/actions/setup-python-workspace');
		expect(host).not.toContain('native-browser-click.host.e2e.test.ts');

		// Step-level DAG ordering:
		// restore-chromium (bg) || setup-agent-vm -> wait: restore-chromium
		// -> chromium (bg) || pnpm build -> wait: chromium -> playwright --version -> Run E2E shard
		const restoreChromium = host.indexOf('      - name: Restore Chromium');
		const setupNode = host.indexOf('      - name: Set up Node workspace');
		const waitRestoreChromium = host.indexOf('      - wait: restore-chromium');
		const chromiumInstall = host.indexOf('      - name: Install Chromium for Playwright');
		const buildWorkspace = host.indexOf('      - name: Build workspace');
		const waitChromium = host.indexOf('      - wait: chromium');
		const recordVersion = host.indexOf('      - name: Record browser version');
		const runShard = host.indexOf('      - name: Run E2E shard');

		expect(restoreChromium).toBeGreaterThan(-1);
		expect(setupNode).toBeGreaterThan(restoreChromium);
		expect(waitRestoreChromium).toBeGreaterThan(setupNode);
		expect(chromiumInstall).toBeGreaterThan(waitRestoreChromium);
		expect(buildWorkspace).toBeGreaterThan(chromiumInstall);
		expect(waitChromium).toBeGreaterThan(buildWorkspace);
		expect(recordVersion).toBeGreaterThan(waitChromium);
		expect(runShard).toBeGreaterThan(recordVersion);

		expect(host).toContain('        id: restore-chromium\n        background: true');
		expect(host).toContain('        id: chromium\n        background: true');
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

	it('caps total Linux containers per PR run at <= 5 (validation + e2e-host shards + check)', async () => {
		const workflow = await readRepositoryFile('.github/workflows/ci.yml');
		const jobIds = parseTopLevelJobIds(workflow);
		expect(jobIds).toEqual(['validation', 'e2e-host', 'check']);

		const host = sliceJobSection(workflow, 'e2e-host', 'check');
		const shardCount = parseE2eMatrixShards(host).length;
		const totalContainers = 1 + shardCount + 1;
		expect(shardCount).toBe(3);
		expect(totalContainers).toBeLessThanOrEqual(5);
	});

	it('requires validation and e2e-host to succeed behind one aggregate check', async () => {
		const workflow = await readRepositoryFile('.github/workflows/ci.yml');
		const aggregate = sliceJobSection(workflow, 'check');

		expect(aggregate).toContain('name: check');
		expect(aggregate).toContain('if: always()');
		expect(aggregate).toContain('timeout-minutes: 5');
		for (const job of ['validation', 'e2e-host']) {
			expect(aggregate).toContain(`      - ${job}`);
		}
		expect(aggregate).toContain('validation=${VALIDATION_RESULT}');
		expect(aggregate).toContain('e2e-host=${E2E_HOST_RESULT}');
		expect(aggregate).toContain('if [[ "${result##*=}" != success ]]');
		expect(aggregate).toContain('exit 1');
		expect(workflow).not.toMatch(/e2e-image-cache:|e2e-vm:|python:test:hermes|test:e2e:inventory/u);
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
