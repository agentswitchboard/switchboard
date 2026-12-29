/** Proves RFC 8628 person CLI device login across unit/Hegel rules, Chromium cards, dual-leg storage triggers, and Cloudflare/Node E2E. Use --help.
 * Input: [--host <both|cloudflare|node>] [--help].
 * Run from the repository root after `pnpm build`: pnpm exec tsx scripts/verify-auth/person-cli-device-login.ts
 * Requires frozen install/build tools and pinned Playwright Chromium. Prints a JSON summary and exits nonzero on any failed step.
 */
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const personCliDeviceLoginHosts = ['both', 'cloudflare', 'node'] as const;
export type PersonCliDeviceLoginHost = (typeof personCliDeviceLoginHosts)[number];

export const personCliDeviceLoginHelp = `Verify Switchboard person CLI device login (RFC 8628 start/poll, /device approval, step-up, DPoP, storage triggers).
Usage: pnpm exec tsx scripts/verify-auth/person-cli-device-login.ts [options]
  --host <both|cloudflare|node>  Host E2E target leg (default: both)
  --help, -h                     Show this help text and exit 0

Steps executed sequentially:
  1. Unit + Hegel property rules (person-cli-device-{contracts,rules,rules.hegel}.unit.test.ts)
  2. Real Chromium card proofs (cli-device-login-card.browser.unit.test.ts)
  3. Dual-leg storage redemption barrier + schema triggers (better-sqlite3 and d1-workerd)
  4. Cloudflare workerd + D1 E2E (person-cli-device-login.host.e2e.test.ts, when --host is both or cloudflare)
  5. Node + SQLite E2E (person-cli-device-login.host.e2e.test.ts, when --host is both or node)

Run from the repository root after \`pnpm install --frozen-lockfile\` and \`pnpm build\` with pinned Chromium installed.
Prints a JSON summary and exits 0 when every step passes, or 1 on any failure or invalid arguments.
`;

export type PersonCliDeviceLoginArgs =
	| { readonly kind: 'help' }
	| { readonly kind: 'run'; readonly host: PersonCliDeviceLoginHost };

interface VerificationStep {
	readonly id: string;
	readonly args: readonly string[];
	readonly signInTestHost?: 'cloudflare' | 'node';
}

export interface VerificationStepResult {
	readonly id: string;
	readonly status: 'PASS' | 'FAIL';
	readonly exitCode: number | null;
	readonly signal: NodeJS.Signals | null;
}

export interface PersonCliDeviceLoginSummary {
	readonly journey: 'person-cli-device-login';
	readonly host: PersonCliDeviceLoginHost;
	readonly verdict: 'PASS' | 'FAIL';
	readonly steps: readonly VerificationStepResult[];
}

function isHostOption(value: string): value is PersonCliDeviceLoginHost {
	return value === 'both' || value === 'cloudflare' || value === 'node';
}

export function parsePersonCliDeviceLoginArgs(argv: readonly string[]): PersonCliDeviceLoginArgs {
	const { values } = parseArgs({
		args: [...argv],
		strict: true,
		allowPositionals: false,
		options: {
			help: { type: 'boolean', short: 'h', default: false },
			host: { type: 'string', default: 'both' },
		},
	});
	if (values.help) {
		return { kind: 'help' };
	}
	if (!isHostOption(values.host)) {
		throw new Error(`Invalid --host value "${values.host}". Expected both, cloudflare, or node.`);
	}
	return { kind: 'run', host: values.host };
}

function buildSteps(host: PersonCliDeviceLoginHost): readonly VerificationStep[] {
	const steps: VerificationStep[] = [
		{
			id: 'unit-and-hegel',
			args: [
				'exec',
				'vitest',
				'run',
				'--config',
				'vitest.config.ts',
				'--project',
				'unit',
				'packages/sign-in-core/src/cli-device-login/person-cli-device-contracts.unit.test.ts',
				'packages/sign-in-core/src/cli-device-login/person-cli-device-rules.unit.test.ts',
				'packages/sign-in-core/src/cli-device-login/person-cli-device-rules.hegel.unit.test.ts',
			],
		},
		{
			id: 'browser-card',
			args: [
				'exec',
				'vitest',
				'run',
				'--config',
				'vitest.config.ts',
				'--project',
				'browser',
				'packages/switchboard-auth-ui/src/approvals/cli-device-login-card.browser.unit.test.ts',
			],
		},
		{
			id: 'storage-and-triggers',
			args: [
				'test:e2e:host',
				'packages/sign-in-test-support/src/person-cli-device-redemption.host.e2e.test.ts',
				'packages/sign-in-test-support/src/sign-in-migration-schema.host.e2e.test.ts',
			],
		},
	];
	if (host === 'both' || host === 'cloudflare') {
		steps.push({
			id: 'e2e-cloudflare',
			signInTestHost: 'cloudflare',
			args: [
				'test:e2e:host',
				'packages/sign-in-test-support/src/person-cli-device-login.host.e2e.test.ts',
			],
		});
	}
	if (host === 'both' || host === 'node') {
		steps.push({
			id: 'e2e-node',
			signInTestHost: 'node',
			args: [
				'test:e2e:host',
				'packages/sign-in-test-support/src/person-cli-device-login.host.e2e.test.ts',
			],
		});
	}
	return steps;
}

function runStep(step: VerificationStep): VerificationStepResult {
	const env: NodeJS.ProcessEnv = { ...process.env };
	if (step.signInTestHost !== undefined) {
		env.SIGN_IN_TEST_HOST = step.signInTestHost;
	}
	const result = spawnSync('pnpm', [...step.args], {
		env,
		stdio: 'inherit',
	});
	const passed = result.error === undefined && result.status === 0 && result.signal === null;
	return {
		id: step.id,
		status: passed ? 'PASS' : 'FAIL',
		exitCode: result.status,
		signal: result.signal,
	};
}

export function runPersonCliDeviceLogin(
	host: PersonCliDeviceLoginHost,
): PersonCliDeviceLoginSummary {
	const results = buildSteps(host).map((step) => runStep(step));
	const allPassed = results.every((result) => result.status === 'PASS');
	return {
		journey: 'person-cli-device-login',
		host,
		verdict: allPassed ? 'PASS' : 'FAIL',
		steps: results,
	};
}

function main(): void {
	try {
		const args = parsePersonCliDeviceLoginArgs(process.argv.slice(2));
		if (args.kind === 'help') {
			process.stdout.write(personCliDeviceLoginHelp);
			return;
		}
		const summary = runPersonCliDeviceLogin(args.host);
		process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
		if (summary.verdict === 'FAIL') {
			process.exitCode = 1;
		}
	} catch (error) {
		process.stderr.write(
			`person-cli-device-login failed: ${error instanceof Error ? error.message : String(error)}\n`,
		);
		process.exitCode = 1;
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	main();
}
