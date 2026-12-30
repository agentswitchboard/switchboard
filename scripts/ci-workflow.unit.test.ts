/// <reference types="node" />
import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const ciWorkflowPath = '.github/workflows/ci.yml';
const nightlyWorkflowPath = '.github/workflows/nightly-node-parity.yml';
const nodeActionPath = '.github/actions/setup-agent-vm/action.yml';
const ciLanes = ['plan', 'validation', 'build-workspace', 'e2e-host', 'e2e-main-smoke'] as const;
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
	const steps = extractStepBlocks(jobSection);
	const restore = requireNamedStep(jobSection, 'Restore Chromium');
	const install = requireNamedStep(jobSection, 'Install Chromium for Playwright');
	expect(restore).toContain('id: restore-chromium\n        background: true');
	expect(steps[steps.indexOf(install) - 1]?.trim()).toBe('- wait: restore-chromium');
	expect(install.trimEnd()).toBe(
		[
			'      - name: Install Chromium for Playwright',
			'        id: chromium',
			'        background: true',
			'        env:',
			'          PLAYWRIGHT_CACHE_HIT: ${{ steps.restore-chromium.outputs.cache-hit }}',
			'        run: node scripts/ensure-playwright-chromium.ts',
		].join('\n'),
	);
	expect(jobSection).not.toContain('playwright install');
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
	it('cancels superseded PR runs without evicting merge groups or main pushes', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		expect(workflow.match(/branches: \[main\]/gu)).toHaveLength(2);
		expect(workflow).toContain('concurrency:');
		expect(workflow).toContain(
			"group: ${{ github.event_name == 'pull_request' && format('ci-pr-{0}', github.event.pull_request.number) || format('ci-{0}-{1}-{2}', github.event_name, github.ref, github.run_id) }}",
		);
		expect(workflow).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
	});

	it('waits for source folder limits and integration tests in validation', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		expect(workflow).not.toMatch(/^\s+validation-(?:static|unit|integration):/mu);
		const validation = sliceJobSection(workflow, 'validation', 'build-workspace');

		expect(validation).toContain('name: Validation');
		expect(validation).toContain('timeout-minutes: 15');
		expect(validation).toContain('uses: ./.github/actions/setup-agent-vm');
		expect(validation).toContain("build: 'false'");
		expect(validation).not.toContain('setup-python-workspace');
		expect(workflow).not.toContain('setup-python-workspace');
		await expect(
			access(path.join(process.cwd(), '.github/actions/setup-python-workspace/action.yml')),
		).rejects.toThrow();
		expect(validation).not.toContain('python:test:host');
		const checkout = extractStepBlocks(validation)[0];
		expect(checkout).toContain('uses: actions/checkout@');
		expect(checkout).toContain('persist-credentials: false');
		expect(checkout).toContain('fetch-depth: 0\n');
		expect(requireNamedStep(validation, 'Test source sizes CLI').trim()).toBe(
			'- name: Test source sizes CLI\n        run: node scripts/verify-source-sizes-cli.ts',
		);
		const folderCheck = requireNamedStep(validation, 'Enforce source folder limits');
		expect(folderCheck).toContain('        background: true\n');
		expect(folderCheck).toContain(
			"        env:\n          BASE_SHA: ${{ github.event.pull_request.base.sha || github.event.merge_group.base_sha || (github.event_name == 'push' && github.event.before != '0000000000000000000000000000000000000000' && github.event.before) || '' }}\n",
		);
		expect(folderCheck).toContain(
			'        run: node scripts/check-source-sizes.ts ${BASE_SHA:+"$BASE_SHA"}\n',
		);

		expect(requireNamedStep(validation, 'Validate flake quarantine').trim()).toBe(
			'- name: Validate flake quarantine\n        run: node scripts/validate-flake-quarantine.ts',
		);
		for (const command of ['pnpm check', 'pnpm test:unit', 'pnpm test:integration']) {
			expect(validation).toContain(`run: ${command}`);
		}

		expect(
			extractStepBlocks(validation)
				.slice(1)
				.map((step) => step.split('\n')[0]?.trim()),
		).toEqual([
			'- name: Set up Node workspace',
			'- name: Validate flake quarantine',
			'- name: Test cache pruning CLI',
			'- name: Test source sizes CLI',
			'- name: Quality checks',
			'- name: Enforce source folder limits',
			'- name: Integration tests',
			'- name: Unit tests',
			'- wait-all:',
		]);
		expect(validation).toContain('        id: integration-tests\n        background: true');
		assertNoConditionalWaitSteps(validation, 'validation');
		expect(validation).not.toMatch(/continue-on-error|--exclude|--retry/u);
	});

	it('shards e2e-host across four runners on a single shard matrix axis with unconditional wait steps', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		const host = sliceJobSection(workflow, 'e2e-host', 'e2e-main-smoke');

		expect(host).toContain('name: E2E (host ${{ matrix.shard }}/4)');
		expect(host).toContain('timeout-minutes: 35');
		expect(host).toContain('fail-fast: false');
		expect(extractMatrixKeys(host)).toEqual(['shard']);
		expect(parseE2eMatrixShards(host)).toEqual([1, 2, 3, 4]);
		expect(host).not.toMatch(/host-docker|vm-mediation/u);
		expect(host.match(/SIGN_IN_TEST_HOST:/gu)).toHaveLength(1);
		expect(host).toContain('uses: ./.github/actions/setup-agent-vm');
		expect(host).not.toContain('setup-system-packages');
		expect(host).not.toContain('uses: ./.github/actions/setup-python-workspace');
		expect(host).not.toContain('native-browser-click.host.e2e.test.ts');

		expect(host).toContain(
			'pnpm --filter ./packages/sign-in-test-support exec playwright --version',
		);
		expect(host).toContain(
			'pnpm exec vitest run --config vitest.config.ts --project e2e-host\n          --shard=${{ matrix.shard }}/4',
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

	it('computes the PR diff without workspace setup and exposes its result', async () => {
		const plan = sliceJobSection(await readRepositoryFile(ciWorkflowPath), 'plan', 'validation');
		expect(plan).toContain('name: Select CI plan');
		expect(plan).toContain('runs-on: ubuntu-latest');
		expect(plan).toContain('timeout-minutes: 5');
		expect(plan).not.toMatch(/^\s+(?:if|needs|continue-on-error):|pnpm|setup-agent-vm/mu);
		expect(plan).toContain('outputs:\n      docs_only: ${{ steps.select.outputs.docs_only }}');
		const steps = extractStepBlocks(plan);
		expect(steps).toHaveLength(3);
		expect(steps[0]).toContain('uses: actions/checkout@');
		expect(steps[0]).toContain('persist-credentials: false');
		expect(steps[0]).toContain(
			"fetch-depth: ${{ github.event_name == 'pull_request' && '0' || '1' }}",
		);
		expect(steps[1]).toContain('uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020');
		expect(steps[1]).toContain('node-version: 24.7.0');
		expect(steps[2]).toContain('id: select\n');
		expect(steps[2]).toContain('CI_EVENT_NAME: ${{ github.event_name }}');
		expect(steps[2]).toContain('CI_DIFF_BASE: ${{ github.event.pull_request.base.sha }}');
		expect(steps[2]).toContain('CI_DIFF_HEAD: ${{ github.event.pull_request.head.sha }}');
		expect(steps[2]).toContain('run: node scripts/select-ci-plan.ts');
	});

	it('routes merge groups, full PRs, docs-only PRs and main pushes through the plan', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		expect(parseTopLevelJobIds(workflow)).toEqual([...ciLanes, 'check', 'prune-caches']);
		expect(workflow).toContain(
			'on:\n  push:\n    branches: [main]\n  pull_request:\n    branches: [main]\n  merge_group:\n    types: [checks_requested]\n\n',
		);
		for (const [index, lane] of ciLanes.entries()) {
			const job = sliceJobSection(workflow, lane, ciLanes[index + 1] ?? 'check');
			if (lane !== 'e2e-host') expect(job).not.toMatch(/^      matrix:/mu);
			expect(job).not.toContain('continue-on-error');
			if (lane === 'plan') continue;
			const fullValidation =
				"github.event_name != 'push' && needs.plan.outputs.docs_only != 'true'";
			const buildCondition =
				"github.event_name == 'push' || needs.plan.outputs.docs_only != 'true'";
			const routing = {
				validation: [fullValidation, 'plan'],
				'build-workspace': [buildCondition, 'plan'],
				'e2e-host': [fullValidation, '[plan, build-workspace]'],
				'e2e-main-smoke': [mainPush, 'build-workspace'],
			} as const;
			const [condition, needs] = routing[lane];
			expect(job).toContain(`\n    if: ${condition}\n`);
			expect(job).toContain(`\n    needs: ${needs}\n`);
			expect(requireNamedStep(job, 'Set up Node workspace')).toContain("build: 'false'");
		}
		expect(sliceJobSection(workflow, 'check', 'prune-caches')).not.toMatch(/^      matrix:/mu);
	});

	it.each([
		[ciWorkflowPath, 'e2e-host'],
		[nightlyWorkflowPath, 'e2e-host-node'],
	])(
		'%s archives the build once with executable modes and exports the artifact name and checksum',
		async (file: string, nextJob: string) => {
			const workflow = await readRepositoryFile(file);
			const build = sliceJobSection(workflow, 'build-workspace', nextJob);
			expect(requireNamedStep(build, 'Set up Node workspace')).toContain("build: 'false'");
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
		},
	);

	it.each([
		[ciWorkflowPath, 'e2e-host', 'e2e-main-smoke', 'Run E2E shard'],
		[nightlyWorkflowPath, 'e2e-host-node', undefined, 'Run Node/SQLite E2E shard'],
		[ciWorkflowPath, 'e2e-main-smoke', 'check', 'Run main smoke'],
	])(
		'%s %s verifies the archive before extraction and checks the CLI is executable before tests',
		async (file, lane, nextLane, testName) => {
			const workflow = await readRepositoryFile(file);
			const job = sliceJobSection(workflow, lane, nextLane);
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

	it('limits cache deletion to a serialized main push job downstream of check', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		const build = sliceJobSection(workflow, 'build-workspace', 'e2e-host');
		expect(build).toContain('pnpm_cache_key: ${{ steps.cache_keys.outputs.pnpm_cache_key }}\n');
		const keys = requireNamedStep(build, 'Export pnpm cache key');
		expect(keys).toContain('id: cache_keys');
		expect(keys).toContain(
			"PNPM_CACHE_KEY: ${{ runner.os }}-pnpm-store-${{ hashFiles('pnpm-lock.yaml') }}\n",
		);
		expect(keys).toContain('echo "pnpm_cache_key=$PNPM_CACHE_KEY" >> "$GITHUB_OUTPUT"');
		expect(build).toContain(
			'playwright_cache_key: ${{ runner.os }}-playwright-1.61.1-chromium-headless-shell\n',
		);
		const prune = sliceJobSection(workflow, 'prune-caches');
		expect(workflow).toContain('\npermissions:\n  contents: read\n\n');
		expect(workflow.match(/permissions:/gu)).toHaveLength(2);
		expect(workflow.match(/actions:\s*write/gu)).toHaveLength(1);
		expect(prune).toContain('    name: Prune superseded main caches\n');
		expect(prune).toContain('    needs: [build-workspace, check]\n');
		expect(prune).toContain(
			`    if: always() && ${mainPush} && needs.build-workspace.result == 'success'\n`,
		);
		expect(prune).toContain(
			'    permissions:\n      contents: read\n      actions: write\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n',
		);
		expect(prune).toContain(
			'    concurrency:\n      group: prune-main-caches\n      cancel-in-progress: false\n',
		);
		expect(prune).not.toContain('continue-on-error');
		const steps = extractStepBlocks(prune);
		expect(steps).toHaveLength(7);
		expect(steps[0]).toContain('uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262');
		expect(steps[0]).toContain('persist-credentials: false');
		expect(steps[1]).toContain('uses: pnpm/action-setup@b906affcce14559ad1aafd4ab0e942779e9f58b1');
		expect(steps[2]).toContain('uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020');
		expect(steps[2]).toContain('node-version: 24.7.0');
		expect(steps[3]).toBe(requireNamedStep(prune, 'Locate pnpm store'));
		expect(steps[3]).toContain(
			'id: pnpm-store\n        run: echo "path=$(pnpm store path)" >> "$GITHUB_OUTPUT"',
		);
		expect(steps[4]).toBe(requireNamedStep(prune, 'Restore pnpm store'));
		expect(steps[4]).toContain(
			'uses: actions/cache/restore@0057852bfaa89a56745cba8c7296529d2fc39830',
		);
		expect(steps[4]).toContain('path: ${{ steps.pnpm-store.outputs.path }}');
		expect(steps[4]).toContain('key: ${{ needs.build-workspace.outputs.pnpm_cache_key }}');
		expect(prune).not.toMatch(/actions\/cache(?:\/save)?@|^\s+cache:/mu);
		expect(steps[5]?.trim()).toBe(
			'- name: Install root dependencies\n        run: pnpm install --frozen-lockfile --ignore-scripts --filter .',
		);
		expect(steps.slice(0, 6).join('\n')).not.toContain('github.token');
		expect(steps[6]?.trimEnd().split('\n').slice(1)).toEqual([
			'        env:',
			'          GH_TOKEN: ${{ github.token }}',
			'          GITHUB_REPOSITORY: ${{ github.repository }}',
			'          GITHUB_RUN_ID: ${{ github.run_id }}',
			'          ACTIVE_PNPM_CACHE_KEY: ${{ needs.build-workspace.outputs.pnpm_cache_key }}',
			'          ACTIVE_PLAYWRIGHT_CACHE_KEY: ${{ needs.build-workspace.outputs.playwright_cache_key }}',
			'        run: node scripts/prune-main-caches.ts',
		]);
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

	it('runs browser components on shard 3 and all six Node parity suites on shard 4', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		const host = sliceJobSection(workflow, 'e2e-host', 'e2e-main-smoke');
		const run = requireNamedStep(host, 'Run focused Node/SQLite parity E2E');
		const browserComponents = requireNamedStep(host, 'Browser component tests');
		const shard = requireNamedStep(host, 'Run E2E shard');
		expect(host.indexOf(browserComponents)).toBeGreaterThan(host.indexOf(shard));
		expect(host.indexOf(run)).toBeGreaterThan(host.indexOf(shard));
		expect(browserComponents).toContain(
			"\n        if: success() && matrix.shard == 3 && steps.chromium.outcome == 'success'\n",
		);
		expect(browserComponents).toContain('\n        run: pnpm test:browser\n');
		expect(run).toContain(
			"\n        if: success() && matrix.shard == 4 && steps.chromium.outcome == 'success'\n",
		);
		expect(run).toContain("AGENT_VM_E2E_SKIP_WORKSPACE_BUILD: '1'\n");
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
		assertArtifactStep(host, {
			name: 'Upload shard timing report',
			condition: 'always()',
			artifact: 'e2e-host-timings-${{ matrix.shard }}',
			path: '${{ runner.temp }}/e2e-host-shard-${{ matrix.shard }}.json',
		});
		assertArtifactStep(host, {
			name: 'Upload node parity timing report',
			condition: 'always() && matrix.shard == 4',
			artifact: 'e2e-host-node-parity-timings',
			path: '${{ runner.temp }}/e2e-host-node-parity.json',
		});
		const summaries = requireNamedStep(host, 'Upload browser failure summaries');
		expect(host.indexOf(summaries)).toBeGreaterThan(host.indexOf(run));
		expect(host.indexOf(summaries)).toBeGreaterThan(host.indexOf(browserComponents));
		assertArtifactStep(host, {
			name: 'Upload browser failure summaries',
			condition: 'failure()',
			artifact: 'sign-in-browser-failures-${{ matrix.shard }}',
			path: '${{ runner.temp }}/switchboard-browser-failures/*.txt',
		});
	});

	it('rejects failure and cancellation everywhere and permits only event-specific skips', async () => {
		const workflow = await readRepositoryFile(ciWorkflowPath);
		const aggregate = sliceJobSection(workflow, 'check', 'prune-caches');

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
		expect(gate).toContain('DOCS_ONLY: ${{ needs.plan.outputs.docs_only }}\n');
		// Keep units process-local. Pin the shell around the skip table exercised below.
		expect(extractRunBlockScript(gate)).toBe(
			[
				'set -euo pipefail',
				'echo "plan=$PLAN_RESULT docs_only=$DOCS_ONLY"',
				'if [[ "$PLAN_RESULT" != success ]]; then exit 1; fi',
				'case "$GITHUB_EVENT_NAME:$DOCS_ONLY" in',
				"  push:false) allowed_skips='validation e2e-host' ;;",
				"  pull_request:true) allowed_skips='validation build-workspace e2e-host e2e-main-smoke' ;;",
				"  pull_request:false|merge_group:false) allowed_skips='e2e-main-smoke' ;;",
				'  *) echo "Invalid CI plan" >&2; exit 1 ;;',
				'esac',
				'results=(',
				'  "validation=${VALIDATION_RESULT}"',
				'  "build-workspace=${BUILD_WORKSPACE_RESULT}"',
				'  "e2e-host=${E2E_HOST_RESULT}"',
				'  "e2e-main-smoke=${E2E_MAIN_SMOKE_RESULT}"',
				')',
				'printf \'%s\\n\' "${results[@]}"',
				'for result in "${results[@]}"; do',
				'  case "$result" in',
				'    *=success) continue ;;',
				'    *=skipped)',
				'      if [[ " $allowed_skips " == *" ${result%=*} "* ]]; then continue; fi ;;',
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
			docsOnly: 'false',
			required: ['plan', 'validation', 'build-workspace', 'e2e-host'],
		},
		{
			event: 'merge_group',
			docsOnly: 'false',
			required: ['plan', 'validation', 'build-workspace', 'e2e-host'],
		},
		{ event: 'merge_group', docsOnly: 'true', required: null },
		{ event: 'merge_group', docsOnly: '', required: null },
		{ event: 'merge_group', docsOnly: 'invalid', required: null },
		{ event: 'pull_request', docsOnly: 'true', required: ['plan'] },
		{ event: 'push', docsOnly: 'false', required: ['plan', 'build-workspace', 'e2e-main-smoke'] },
		{ event: 'push', docsOnly: 'true', required: null },
		{ event: 'pull_request', docsOnly: '', required: null },
		{ event: 'pull_request', docsOnly: 'invalid', required: null },
		{ event: 'push', docsOnly: '', required: null },
		{ event: 'push', docsOnly: 'invalid', required: null },
	])(
		'checks every lane outcome for $event with docs_only="$docsOnly"',
		async ({ event, docsOnly, required }) => {
			const workflow = await readRepositoryFile(ciWorkflowPath);
			const script = extractRunBlockScript(sliceJobSection(workflow, 'check', 'prune-caches'));
			const skipCases = [
				...script.matchAll(/^  ([a-z_:|]+)\) allowed_skips='([a-z0-9 -]+)' ;;/gmu),
			];
			const allowedSkips = skipCases
				.find((match) => match[1]?.split('|').includes(`${event}:${docsOnly}`))?.[2]
				?.split(' ');
			const outcomes = ['success', 'failure', 'cancelled', 'skipped'];
			const combinations = ciLanes.reduce<string[][]>(
				(rows) => rows.flatMap((row) => outcomes.map((value) => [...row, value])),
				[[]],
			);
			expect(combinations).toHaveLength(1024);
			for (const results of combinations) {
				const allowed =
					allowedSkips !== undefined &&
					ciLanes.every(
						(lane, index) =>
							results[index] === 'success' ||
							(results[index] === 'skipped' && allowedSkips.includes(lane)),
					);
				const expected =
					required !== null &&
					ciLanes.every(
						(lane, index) =>
							results[index] === 'success' ||
							(results[index] === 'skipped' && !required.includes(lane)),
					);
				expect(allowed, results.join(', ')).toBe(expected);
			}
		},
	);

	it('runs the full Node/SQLite host matrix at 07:00 UTC daily and on demand', async () => {
		const workflow = await readRepositoryFile(nightlyWorkflowPath);
		expect(workflow).toMatch(
			/^on:\n  schedule:\n    - cron: '0 7 \* \* \*'\n  workflow_dispatch:\n\n/mu,
		);
		expect(workflow).toMatch(
			/^concurrency:\n  group: nightly-node-parity\n  cancel-in-progress: false\n/mu,
		);
		expect(parseTopLevelJobIds(workflow)).toEqual(['build-workspace', 'e2e-host-node']);
		expect(workflow).toContain('permissions:\n  contents: read\n\n');
		expect(workflow).not.toMatch(/write|continue-on-error/u);
		const node = sliceJobSection(workflow, 'e2e-host-node');
		expect(node).toContain('\n    needs: build-workspace\n');
		expect(node).toContain('SIGN_IN_PAIR_CENTRAL_BIN: ${{ vars.SIGN_IN_PAIR_CENTRAL_BIN }}');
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
				.map(async (fileName: string) => ({
					fileName,
					workflow: await readRepositoryFile(`.github/workflows/${fileName}`),
				})),
		);
		expect(workflows.length).toBeGreaterThan(0);
		for (const { fileName, workflow } of workflows) {
			expect(workflow).not.toMatch(/actions\/cache@/iu);
			if (fileName !== 'ci.yml') {
				expect(workflow).not.toMatch(
					/actions:\s*write|actions\/cache\/save@|save-pnpm-cache:|restore-build|Restore workspace build|node[\d.]+-workspace-build-/iu,
				);
			}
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
	expect(requireNamedStep(job, 'Set up Node workspace')).toContain("build: 'false'");
	assertChromiumCache(requireNamedStep(job, 'Restore Chromium'), 'restore');
	const parity = sliceJobSection(await readRepositoryFile(nightlyWorkflowPath), 'e2e-host-node');
	for (const name of ['Restore Chromium', 'Install Chromium for Playwright'])
		expect(requireNamedStep(job, name)).toBe(requireNamedStep(parity, name));
	expect(job.match(/pnpm build/gu)).toHaveLength(1);
	expect(requireNamedStep(job, 'Build workspace').trim()).toBe(
		'- name: Build workspace\n        run: pnpm build',
	);
	expect(job.indexOf('run: pnpm build')).toBeLessThan(job.indexOf('- wait: chromium'));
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
