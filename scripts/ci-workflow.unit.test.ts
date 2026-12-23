/// <reference types="node" />
import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const ciWorkflowPath = '.github/workflows/ci.yml';
const nightlyWorkflowPath = '.github/workflows/nightly-node-parity.yml';
const nodeActionPath = '.github/actions/setup-agent-vm/action.yml';
const ciLanes = [
	'validation',
	'build-workspace',
	'e2e-host',
	'e2e-host-node-parity',
	'e2e-main-smoke',
] as const;
const mainPush = "github.event_name == 'push' && github.ref == 'refs/heads/main'";
const artifactName = 'workspace-build-${{ github.run_id }}-${{ github.run_attempt }}';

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
	return stepsBody.split(/\n(?=      - )/u);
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

function assertE2eWaitSteps(jobSection: string, jobId: string): void {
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

function assertChromiumCache(step: string, operation: 'restore' | 'save'): void {
	expect(step).toContain(
		`uses: actions/cache/${operation}@0057852bfaa89a56745cba8c7296529d2fc39830`,
	);
	expect(step).toContain('path: .cache/ms-playwright');
	expect(step).toContain('key: ${{ runner.os }}-playwright-1.61.1-chromium-headless-shell');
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
		const validation = sliceJobSection(workflow, 'validation', 'build-workspace');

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

		expect(
			extractStepBlocks(validation)
				.slice(1)
				.map((step) => step.split('\n')[0]?.trim()),
		).toEqual([
			'- name: Set up Python workspace',
			'- name: Set up Node workspace',
			'- wait: setup-python',
			'- name: Host Python tests',
			'- name: Quality checks',
			'- wait: python-tests',
			'- name: Integration tests',
			'- name: Unit tests',
			'- wait-all:',
		]);
		expect(validation).toContain('        id: setup-python\n        background: true');
		expect(validation).toContain('        id: python-tests\n        background: true');
		expect(validation).toContain('        id: integration-tests\n        background: true');
		assertNoConditionalWaitSteps(validation, 'validation');
		expect(validation).not.toMatch(/continue-on-error|--exclude|--retry/u);
	});

	it('shards e2e-host across five runners on a single shard matrix axis with unconditional wait steps', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		const host = sliceJobSection(workflow, 'e2e-host', 'e2e-host-node-parity');

		expect(host).toContain('name: E2E (host ${{ matrix.shard }}/5)');
		expect(host).toContain('timeout-minutes: 35');
		expect(host).toContain('fail-fast: false');
		expect(extractMatrixKeys(host)).toEqual(['shard']);
		expect(parseE2eMatrixShards(host)).toEqual([1, 2, 3, 4, 5]);
		expect(host).not.toMatch(/host-docker|vm-mediation/u);
		expect(host).not.toMatch(/^\s+SIGN_IN_TEST_HOST:/mu);
		expect(host).toContain('uses: ./.github/actions/setup-agent-vm');
		expect(host).not.toContain('setup-system-packages');
		expect(host).not.toContain('uses: ./.github/actions/setup-python-workspace');
		expect(host).not.toContain('native-browser-click.host.e2e.test.ts');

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
			'pnpm exec vitest run --config vitest.config.ts --project e2e-host\n          --shard=${{ matrix.shard }}/5',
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

	it('requires validation, five shards and Node parity on all PRs, with smoke only on main pushes', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		expect(parseTopLevelJobIds(workflow)).toEqual([...ciLanes, 'check']);
		expect(workflow).toContain(
			'on:\n  push:\n    branches: [main]\n  pull_request:\n    branches: [main]\n\n',
		);
		for (const [index, lane] of ciLanes.entries()) {
			const job = sliceJobSection(workflow, lane, ciLanes[index + 1] ?? 'check');
			if (lane !== 'e2e-host') expect(job).not.toMatch(/^      matrix:/mu);
			if (lane === 'build-workspace') {
				expect(job).not.toMatch(/^    (?:if|needs):/mu);
			} else {
				const condition = lane === 'e2e-main-smoke' ? mainPush : "github.event_name != 'push'";
				expect(job).toContain(`\n    if: ${condition}\n`);
			}
			expect(job).not.toContain('continue-on-error');
			expect(requireNamedStep(job, 'Set up Node workspace')).toContain("build: 'false'");
		}
		expect(sliceJobSection(workflow, 'check')).not.toMatch(/^      matrix:/mu);
	});

	it('archives the build with executable modes and exports the artifact name and checksum', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		const build = sliceJobSection(workflow, 'build-workspace', 'e2e-host');
		expect(workflow.match(/pnpm build/gu)).toHaveLength(1);
		const compile = requireNamedStep(build, 'Build workspace');
		expect(compile).toContain('run: pnpm build');
		expect(compile).not.toContain('if:');
		const archive = requireNamedStep(build, 'Package workspace build');
		expect(build.indexOf(archive)).toBeGreaterThan(build.indexOf(compile));
		expect(archive).not.toContain('if:');
		expect(archive).toContain('id: package_build\n');
		expect(extractRunBlockScript(archive).split('\n')).toEqual([
			'set -euo pipefail',
			'tar --zstd -cf "${RUNNER_TEMP}/workspace-build.tar.zst" \\',
			'  packages/*/dist \\',
			'  packages/oauth-approval-ui/__generated__ \\',
			'  packages/sign-in-core/__generated__',
			'build_sha512=$(sha512sum "${RUNNER_TEMP}/workspace-build.tar.zst" | awk \'{print $1}\')',
			'printf \'build_sha512=%s\\n\' "$build_sha512" >> "${GITHUB_OUTPUT}"',
		]);
		const upload = requireNamedStep(build, 'Upload workspace build');
		expect(build.indexOf(upload)).toBeGreaterThan(build.indexOf(archive));
		expect(build).toContain(`    outputs:\n      artifact-name: ${artifactName}\n`);
		expect(build).toContain(
			'      build_sha512: ${{ steps.package_build.outputs.build_sha512 }}\n',
		);
		expect(upload).toContain('uses: actions/upload-artifact@');
		expect(upload).not.toContain('if:');
		expect(upload).toContain(`name: ${artifactName}\n`);
		expect(upload).toContain('if-no-files-found: error');
		expect(upload).toContain('retention-days: 1\n');
		expect(upload).toContain('path: ${{ runner.temp }}/workspace-build.tar.zst\n');
		expect(upload).toContain('compression-level: 0\n');
	});

	it.each([
		['e2e-host', 'e2e-host-node-parity', 'Run E2E shard'],
		['e2e-host-node-parity', 'e2e-main-smoke', 'Run focused Node/SQLite parity E2E'],
		['e2e-main-smoke', 'check', 'Run main smoke'],
	])(
		'%s verifies the archive before extraction and checks the CLI is executable before tests',
		async (lane, nextLane, testName) => {
			const workflow = await readRepositoryFile(ciWorkflowPath);
			const job = sliceJobSection(workflow, lane, nextLane);
			expect(job).toContain('\n    needs: build-workspace\n');
			expect(job).toContain(
				'PLAYWRIGHT_BROWSERS_PATH: ${{ github.workspace }}/.cache/ms-playwright',
			);
			const steps = extractStepBlocks(job)
				.slice(1)
				.map((step) => step.split('\n')[0]?.trim());
			expect(steps.slice(0, 8)).toEqual([
				'- name: Restore Chromium',
				'- name: Set up Node workspace',
				'- wait: restore-chromium',
				'- name: Install Chromium for Playwright',
				'- name: Download workspace build',
				'- name: Verify and extract workspace build',
				'- wait: chromium',
				'- name: Record browser version',
			]);
			expect(steps.indexOf(`- name: ${testName}`)).toBeGreaterThan(7);
			const restore = requireNamedStep(job, 'Restore Chromium');
			assertChromiumCache(restore, 'restore');
			expect(restore).not.toContain('if:');
			expect(requireNamedStep(job, 'Install Chromium for Playwright')).toContain(
				'playwright install --with-deps --only-shell chromium',
			);
			const download = requireNamedStep(job, 'Download workspace build');
			expect(download).toContain('uses: actions/download-artifact@');
			expect(download).toContain('name: ${{ needs.build-workspace.outputs.artifact-name }}\n');
			expect(download).toContain('path: ${{ runner.temp }}\n');
			expect(download).not.toContain('if:');
			const extract = requireNamedStep(job, 'Verify and extract workspace build');
			expect(extract).not.toContain('if:');
			expect(extract).toContain(
				'BUILD_SHA512: ${{ needs.build-workspace.outputs.build_sha512 }}\n',
			);
			expect(extractRunBlockScript(extract).split('\n')).toEqual([
				'set -euo pipefail',
				'trap \'rm -f "${RUNNER_TEMP}/workspace-build.tar.zst"\' EXIT',
				'printf \'%s  %s\\n\' "$BUILD_SHA512" "${RUNNER_TEMP}/workspace-build.tar.zst" | sha512sum --check -',
				'tar --zstd -xf "${RUNNER_TEMP}/workspace-build.tar.zst"',
				'test -x packages/sign-in-host-node/dist/cli/sign-in-host-node.js',
			]);
			const run = requireNamedStep(job, testName);
			expect(run).toContain("AGENT_VM_E2E_SKIP_WORKSPACE_BUILD: '1'\n");
			expect(run).not.toContain('if:');
			expect(job.indexOf(extract)).toBeLessThan(job.indexOf(run));
			expect(job).not.toMatch(/pnpm build|restore-build|--exclude|--retry/u);
			assertE2eWaitSteps(job, lane);
		},
	);

	it('allows only the main push build to save the pnpm store on cache misses', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		const action = await readRepositoryFile(nodeActionPath);
		const build = sliceJobSection(workflow, 'build-workspace', 'e2e-host');
		expect(workflow + action).not.toMatch(/actions\/cache@|^\s+cache:/mu);
		expect(workflow.match(/save-pnpm-cache:/gu)).toHaveLength(1);
		expect(requireNamedStep(build, 'Set up Node workspace')).toContain("save-pnpm-cache: 'true'");
		expect(action).toMatch(/  save-pnpm-cache:\n(?:    .+\n)*    default: 'false'/u);
		expect(action).toContain(
			'id: pnpm-store\n      shell: bash\n      run: echo "path=$(pnpm store path)" >> "$GITHUB_OUTPUT"',
		);
		expect(action).toContain(
			"if: inputs.build == 'true'\n      shell: bash\n      run: pnpm build",
		);
		expect(action.match(/actions\/cache\/save@/gu)).toHaveLength(1);
		const storeKey = "${{ runner.os }}-pnpm-store-${{ hashFiles('pnpm-lock.yaml') }}";
		const restore = action.slice(
			action.indexOf('    - name: Restore pnpm store'),
			action.indexOf('    - name: Install Node workspace'),
		);
		expect(restore).toContain('id: restore-pnpm');
		expect(restore).not.toContain('if:');
		expect(restore).toContain('uses: actions/cache/restore@');
		expect(restore).toContain('restore-keys: ${{ runner.os }}-pnpm-store-');
		const save =
			action.slice(action.indexOf('    - name: Save pnpm store')).split('\n    - ')[0] ?? '';
		expect(save).toContain('uses: actions/cache/save@');
		expect(save).toContain(
			`if: ${mainPush} && steps.restore-pnpm.outputs.cache-hit != 'true' && inputs.save-pnpm-cache == 'true'\n`,
		);
		for (const step of [restore, save]) {
			expect(step).toContain('path: ${{ steps.pnpm-store.outputs.path }}');
			expect(step).toContain(`key: ${storeKey}\n`);
		}
	});

	it('warms and saves Chromium once on a main push cache miss', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		const build = sliceJobSection(workflow, 'build-workspace', 'e2e-host');
		expect(build).toContain(
			'PLAYWRIGHT_BROWSERS_PATH: ${{ github.workspace }}/.cache/ms-playwright',
		);
		expect(workflow.match(/actions\/cache\/save@/gu)).toHaveLength(1);
		const warm = requireNamedStep(build, 'Restore Chromium');
		assertChromiumCache(warm, 'restore');
		expect(warm).toContain('id: restore-chromium');
		expect(warm).toContain(`if: ${mainPush}\n`);
		const install = requireNamedStep(build, 'Warm Chromium cache');
		expect(install).toContain('playwright install --only-shell chromium');
		const save = requireNamedStep(build, 'Save Chromium');
		assertChromiumCache(save, 'save');
		for (const step of [install, save]) {
			expect(step).toContain(
				`if: ${mainPush} && steps.restore-chromium.outputs.cache-hit != 'true'\n`,
			);
		}
		expect(build.indexOf(install)).toBeGreaterThan(build.indexOf(warm));
		expect(build.indexOf(save)).toBeGreaterThan(build.indexOf(install));
	});

	it('smokes passkey sign-in and management boundaries on the default host', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		const smoke = sliceJobSection(workflow, 'e2e-main-smoke', 'check');
		expect(smoke).not.toContain('SIGN_IN_TEST_HOST');
		expect(
			extractRunBlockScript(requireNamedStep(smoke, 'Run main smoke'), '>-').split('\n'),
		).toEqual([
			'pnpm exec vitest run --config vitest.config.ts --project e2e-host',
			'packages/sign-in-test-support/src/people-passkey-sign-in.host.e2e.test.ts',
			'packages/sign-in-test-support/src/management-boundaries.host.e2e.test.ts',
		]);
	});

	it('runs the five focused Node/SQLite host suites with unconditional waits and scoped artifacts', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		const node = sliceJobSection(workflow, 'e2e-host-node-parity', 'e2e-main-smoke');
		const run = requireNamedStep(node, 'Run focused Node/SQLite parity E2E');
		const browserComponents = requireNamedStep(node, 'Browser component tests');
		expect(browserComponents).not.toContain('if:');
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
		expect(node.indexOf(requireNamedStep(node, 'Verify and extract workspace build'))).toBeLessThan(
			node.indexOf(browserComponents),
		);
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

	it('rejects failure and cancellation everywhere and permits only event-specific skips', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		const aggregate = sliceJobSection(workflow, 'check');

		expect(aggregate).toContain('name: check');
		expect(aggregate).toContain('\n    if: always()\n');
		expect(aggregate).toContain('timeout-minutes: 5');
		const needs = /^    needs:\n((?:      - [a-z0-9-]+\n)+)/mu.exec(aggregate);
		expect(
			needs?.[1]
				?.trimEnd()
				.split('\n')
				.map((line) => line.slice('      - '.length)),
		).toEqual(ciLanes);
		expect(aggregate).not.toMatch(/continue-on-error/u);
		expect(workflow).not.toMatch(/e2e-image-cache:|e2e-vm:|python:test:hermes|test:e2e:inventory/u);

		const gate = requireNamedStep(aggregate, 'Require CI lanes to pass');
		expect(gate).not.toMatch(/^        if:/mu);
		for (const lane of ciLanes) {
			const variable = lane.toUpperCase().replaceAll('-', '_');
			expect(gate).toContain(`${variable}_RESULT: \${{ needs.${lane}.result }}\n`);
		}
		// Unit tests stay process-local. Pin the complete Bash allowlist, including the default refusal.
		expect(extractRunBlockScript(gate)).toBe(
			[
				'set -euo pipefail',
				'results=(',
				'  "validation=${VALIDATION_RESULT}"',
				'  "build-workspace=${BUILD_WORKSPACE_RESULT}"',
				'  "e2e-host=${E2E_HOST_RESULT}"',
				'  "e2e-host-node-parity=${E2E_HOST_NODE_PARITY_RESULT}"',
				'  "e2e-main-smoke=${E2E_MAIN_SMOKE_RESULT}"',
				')',
				'printf \'%s\\n\' "${results[@]}"',
				'for result in "${results[@]}"; do',
				'  case "$result" in',
				'    *=success) continue ;;',
				'    validation=skipped|e2e-host=skipped|e2e-host-node-parity=skipped)',
				'      if [[ "$GITHUB_EVENT_NAME" == push ]]; then continue; fi ;;',
				'    e2e-main-smoke=skipped)',
				'      if [[ "$GITHUB_EVENT_NAME" != push ]]; then continue; fi ;;',
				'  esac',
				'  echo "CI lane did not pass: ${result}" >&2',
				'  exit 1',
				'done',
			].join('\n'),
		);
	});

	it.each([
		{
			event: 'pull_request',
			required: ['validation', 'build-workspace', 'e2e-host', 'e2e-host-node-parity'],
		},
		{ event: 'push', required: ['build-workspace', 'e2e-main-smoke'] },
	])('requires success from every mandatory lane on $event', async ({ event, required }) => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		const script = extractRunBlockScript(sliceJobSection(workflow, 'check'));
		const skipCases = script.matchAll(
			/^    ([a-z0-9=|-]+)\)\n      if \[\[ "\$GITHUB_EVENT_NAME" (==|!=) push \]\]; then continue; fi ;;/gmu,
		);
		const allowedSkips = new Set<string>();
		for (const [, patterns, operator] of skipCases) {
			if ((operator === '==') === (event === 'push')) {
				for (const pattern of patterns?.split('|') ?? []) allowedSkips.add(pattern);
			}
		}
		const outcomes = ['success', 'failure', 'cancelled', 'skipped'];
		const combinations = ciLanes.reduce<string[][]>(
			(rows) => rows.flatMap((row) => outcomes.map((value) => [...row, value])),
			[[]],
		);
		for (const results of combinations) {
			const allowed = ciLanes.every(
				(lane, index) =>
					results[index] === 'success' || allowedSkips.has(`${lane}=${results[index]}`),
			);
			const expected = ciLanes.every(
				(lane, index) =>
					results[index] === 'success' ||
					(results[index] === 'skipped' && !required.includes(lane)),
			);
			expect(allowed, results.join(', ')).toBe(expected);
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
		assertE2eWaitSteps(node, 'e2e-host-node');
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

it('measures both hosts daily and retains only performance JSON with read-only permissions', async () => {
	const workflow = await readRepositoryFile('.github/workflows/nightly-page-performance.yml');
	expect(workflow).toContain("on:\n  schedule:\n    - cron: '0 8 * * *'\n  workflow_dispatch:\n");
	expect(workflow).toContain(
		'permissions:\n  contents: read\n\nconcurrency:\n  group: nightly-page-performance\n  cancel-in-progress: false',
	);
	expect(workflow).not.toMatch(/write|id-token|continue-on-error|publish|release/iu);
	const job = sliceJobSection(workflow, 'page-performance');
	assertE2eWaitSteps(job, 'page-performance');
	const parity = sliceJobSection(await readRepositoryFile(nightlyWorkflowPath), 'e2e-host-node');
	for (const name of [
		'Restore Chromium',
		'Install Chromium for Playwright',
		'Restore workspace build',
		'Build workspace',
	])
		expect(requireNamedStep(job, name)).toBe(requireNamedStep(parity, name));
	const upload = requireNamedStep(job, 'Upload performance reports');
	expect(upload).toContain('if: always()');
	expect(upload).toContain('name: nightly-page-performance-report');
	expect(upload).toContain('retention-days: 30');
	expect(upload).toContain(
		'uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9',
	);
	for (const host of ['cloudflare', 'node']) {
		const run = requireNamedStep(job, 'Measure ' + host);
		expect(run).toContain("SIGN_IN_TEST_HOST: '" + host + "'");
		const file = 'page-performance-' + host + '.json';
		expect(run).toContain('SWITCHBOARD_PERF_REPORT_PATH: ${{ runner.temp }}/' + file);
		expect(run).toContain(
			'--project e2e-host\n          packages/sign-in-test-support/src/page-performance.host.e2e.test.ts',
		);
		expect(requireNamedStep(job, 'Summarize ' + host)).toContain(
			'--from-e2e-report "$RUNNER_TEMP/' + file + '" --markdown-summary >> "$GITHUB_STEP_SUMMARY"',
		);
		expect(upload).toContain('${{ runner.temp }}/' + file);
	}
});
