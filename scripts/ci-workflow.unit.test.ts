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

describe('Switchboard CI workflow topology', () => {
	it('cancels superseded PR runs without cancelling pushes to main', async () => {
		const workflow = await readRepositoryFile('.github/workflows/ci.yml');
		expect(workflow.match(/branches: \[main\]/gu)).toHaveLength(2);
		expect(workflow).toContain('concurrency:');
		expect(workflow).toContain('group: ci-${{ github.event.pull_request.number || github.ref }}');
		expect(workflow).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
	});

	it('splits validation into parallel static, unit, and integration jobs with proper step concurrency', async () => {
		const workflow = await readRepositoryFile('.github/workflows/ci.yml');
		const staticJob = sliceJobSection(workflow, 'validation-static', 'validation-unit');
		const unitJob = sliceJobSection(workflow, 'validation-unit', 'validation-integration');
		const integrationJob = sliceJobSection(workflow, 'validation-integration', 'e2e-host');

		// validation-static: parallel Node + Python setup, background Python tests + foreground pnpm check, wait-all
		expect(staticJob).toContain('      - parallel:');
		expect(staticJob).toContain('uses: ./.github/actions/setup-agent-vm');
		expect(staticJob).toContain("build: 'false'");
		expect(staticJob).toContain('uses: ./.github/actions/setup-python-workspace');
		const pythonBg = staticJob.indexOf('      - name: Host Python tests');
		const checkStep = staticJob.indexOf('      - name: Quality checks');
		const waitAll = staticJob.indexOf('      - wait-all:');
		expect(pythonBg).toBeGreaterThan(-1);
		expect(staticJob).toContain('        background: true');
		expect(staticJob).toContain('        run: pnpm python:test:host');
		expect(checkStep).toBeGreaterThan(pythonBg);
		expect(staticJob).toContain('        run: pnpm check');
		expect(waitAll).toBeGreaterThan(checkStep);
		expect(staticJob).not.toMatch(/continue-on-error|--exclude|--retry/u);

		// validation-unit: setup-agent-vm (build=true) + pnpm test:unit, no Python setup
		expect(unitJob).toContain('uses: ./.github/actions/setup-agent-vm');
		expect(unitJob).toContain("build: 'true'");
		expect(unitJob).toContain('run: pnpm test:unit');
		expect(unitJob).not.toContain('uses: ./.github/actions/setup-python-workspace');
		expect(unitJob).not.toMatch(/continue-on-error|--exclude|--retry/u);

		// validation-integration: parallel Node + Python setup -> pnpm build -> pnpm test:integration
		expect(integrationJob).toContain('      - parallel:');
		expect(integrationJob).toContain('uses: ./.github/actions/setup-agent-vm');
		expect(integrationJob).toContain("build: 'false'");
		expect(integrationJob).toContain('uses: ./.github/actions/setup-python-workspace');
		const buildStep = integrationJob.indexOf('      - name: Build workspace');
		const integrationStep = integrationJob.indexOf('      - name: Integration tests');
		expect(buildStep).toBeGreaterThan(-1);
		expect(integrationStep).toBeGreaterThan(buildStep);
		expect(integrationJob).toContain('run: pnpm build');
		expect(integrationJob).toContain('run: pnpm test:integration');
		expect(integrationJob).not.toMatch(/continue-on-error|--exclude|--retry/u);
	});

	it('shards e2e-host across 8 runners with background Chromium install and per-shard artifacts', async () => {
		const workflow = await readRepositoryFile('.github/workflows/ci.yml');
		const host = sliceJobSection(workflow, 'e2e-host', 'check');

		expect(host).toContain('name: E2E (host ${{ matrix.shard }}/8)');
		expect(host).toContain('timeout-minutes: 20');
		expect(host).toContain('fail-fast: false');
		expect(host).toContain('shard: [1, 2, 3, 4, 5, 6, 7, 8]');
		expect(host).not.toMatch(/host-docker|vm-mediation/u);
		expect(host).toContain('uses: ./.github/actions/setup-agent-vm');
		expect(host).not.toContain('setup-system-packages');
		expect(host).not.toContain('uses: ./.github/actions/setup-python-workspace');
		expect(host).not.toContain('native-browser-click.host.e2e.test.ts');

		// Step ordering: parallel (Node setup + Chromium cache) -> background Chromium -> foreground build -> wait: chromium -> version -> shard run
		const parallelSetup = host.indexOf('      - parallel:');
		const chromiumInstall = host.indexOf('      - name: Install Chromium for Playwright');
		const buildWorkspace = host.indexOf('      - name: Build workspace');
		const waitChromium = host.indexOf('      - wait: chromium');
		const recordVersion = host.indexOf('      - name: Record browser version');
		const runShard = host.indexOf('      - name: Run E2E shard');
		expect(parallelSetup).toBeGreaterThan(-1);
		expect(chromiumInstall).toBeGreaterThan(parallelSetup);
		expect(buildWorkspace).toBeGreaterThan(chromiumInstall);
		expect(waitChromium).toBeGreaterThan(buildWorkspace);
		expect(recordVersion).toBeGreaterThan(waitChromium);
		expect(runShard).toBeGreaterThan(recordVersion);

		expect(host).toContain('        id: chromium\n        background: true');
		expect(host).toContain(
			'pnpm --filter ./packages/sign-in-test-support exec playwright install --with-deps --only-shell chromium',
		);
		expect(host).toContain(
			'pnpm --filter ./packages/sign-in-test-support exec playwright --version',
		);
		expect(host).toContain(
			'pnpm exec vitest run --config vitest.config.ts --project e2e-host\n          --shard=${{ matrix.shard }}/8',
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

	it('requires all four CI lanes to succeed behind one aggregate check', async () => {
		const workflow = await readRepositoryFile('.github/workflows/ci.yml');
		const aggregate = sliceJobSection(workflow, 'check');

		expect(aggregate).toContain('name: check');
		expect(aggregate).toContain('if: always()');
		for (const job of [
			'validation-static',
			'validation-unit',
			'validation-integration',
			'e2e-host',
		]) {
			expect(aggregate).toContain(`      - ${job}`);
		}
		expect(aggregate).toContain('validation-static=${VALIDATION_STATIC_RESULT}');
		expect(aggregate).toContain('validation-unit=${VALIDATION_UNIT_RESULT}');
		expect(aggregate).toContain('validation-integration=${VALIDATION_INTEGRATION_RESULT}');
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
