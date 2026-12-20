/** Proves sign-in dual-slot KEK custody, independent ML-DSA-65 recovery, D1 fresh primary reads, and org reconciliation across unit/Hegel, dual-storage integration, schema migrations, and Cloudflare/Node E2E. Use --help.
 * Input: [--host <both|cloudflare|node>] [--help].
 * Run from the repository root after `pnpm build`: pnpm exec tsx scripts/verify-auth/sign-in-dual-slot-kek.ts
 * Requires Node 24.7.0, frozen dependencies, and built workspace packages. Prints a JSON summary and exits nonzero on any failed step.
 */
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const signInDualSlotKekHosts = ['both', 'cloudflare', 'node'] as const;
export type SignInDualSlotKekHost = (typeof signInDualSlotKekHosts)[number];

export const signInDualSlotKekHelp = `Verify Switchboard sign-in dual-slot KEK custody (state machine, independent recovery auth, D1 fresh primary reads, write floor/quota, org reconciliation).
Usage: pnpm exec tsx scripts/verify-auth/sign-in-dual-slot-kek.ts [options]
  --host <both|cloudflare|node>  Host E2E target leg (default: both)
  --help, -h                     Show this help text and exit 0

Steps executed sequentially:
  1. Unit, golden-vector provenance, and Hegel stateful property suites (dual-slot machine, recovery auth, org key-change, custody races, token signer, worker configuration)
  2. Dual-storage custody and recovery integration (better-sqlite3 and Miniflare workerd D1: planned rotation, intact loss, interrupted restore, replica lag, malformed-slot Worker and Node host recovery, admin retries)
  3. Dual-leg migration schema verification (0010_sign_in_dual_slot_kek_custody.sql on better-sqlite3 and d1-workerd)
  4. Cloudflare workerd + D1 E2E (signing-key-admin.host.e2e.test.ts, when --host is both or cloudflare)
  5. Node + SQLite E2E (signing-key-admin.host.e2e.test.ts, when --host is both or node)

Run from the repository root after \`pnpm install --frozen-lockfile\` and \`pnpm build\`.
Prints a JSON summary and exits 0 when every step passes, or 1 on any failure or invalid arguments.
`;

export type SignInDualSlotKekArgs =
	| { readonly kind: 'help' }
	| { readonly kind: 'run'; readonly host: SignInDualSlotKekHost };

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

export interface SignInDualSlotKekSummary {
	readonly journey: 'sign-in-dual-slot-kek';
	readonly host: SignInDualSlotKekHost;
	readonly verdict: 'PASS' | 'FAIL';
	readonly steps: readonly VerificationStepResult[];
}

function isHostOption(value: string): value is SignInDualSlotKekHost {
	return value === 'both' || value === 'cloudflare' || value === 'node';
}

export function parseSignInDualSlotKekArgs(argv: readonly string[]): SignInDualSlotKekArgs {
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

function buildSteps(host: SignInDualSlotKekHost): readonly VerificationStep[] {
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
				'packages/sign-in-core/src/signing-keys/dual-slot-kek-machine.unit.test.ts',
				'packages/sign-in-core/src/signing-keys/dual-slot-kek-machine.hegel.unit.test.ts',
				'packages/sign-in-core/src/signing-keys/independent-recovery-auth.unit.test.ts',
				'packages/sign-in-core/src/organizations/organization-key-change.unit.test.ts',
				'packages/sign-in-test-support/src/signing-keys/signing-key-custody-race.unit.test.ts',
				'packages/sign-in-test-support/src/signing-keys/switchboard-token-signer.unit.test.ts',
				'packages/sign-in-host-cloudflare/src/worker-configuration.unit.test.ts',
			],
		},
		{
			id: 'integration-dual-storage',
			args: [
				'exec',
				'vitest',
				'run',
				'--config',
				'vitest.config.ts',
				'--project',
				'integration',
				'packages/sign-in-test-support/src/signing-keys/dual-slot-kek-custody.integration.test.ts',
				'packages/sign-in-test-support/src/signing-keys/signing-key-admin.integration.test.ts',
				'packages/sign-in-host-node/src/sign-in-node-host-recovery.integration.test.ts',
			],
		},
		{
			id: 'migration-schema',
			args: [
				'test:e2e:host',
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
				'packages/sign-in-test-support/src/signing-keys/signing-key-admin.host.e2e.test.ts',
			],
		});
	}
	if (host === 'both' || host === 'node') {
		steps.push({
			id: 'e2e-node',
			signInTestHost: 'node',
			args: [
				'test:e2e:host',
				'packages/sign-in-test-support/src/signing-keys/signing-key-admin.host.e2e.test.ts',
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

export function runSignInDualSlotKek(host: SignInDualSlotKekHost): SignInDualSlotKekSummary {
	const results = buildSteps(host).map((step) => runStep(step));
	const allPassed = results.every((result) => result.status === 'PASS');
	return {
		journey: 'sign-in-dual-slot-kek',
		host,
		verdict: allPassed ? 'PASS' : 'FAIL',
		steps: results,
	};
}

function main(): void {
	try {
		const args = parseSignInDualSlotKekArgs(process.argv.slice(2));
		if (args.kind === 'help') {
			process.stdout.write(signInDualSlotKekHelp);
			return;
		}
		const summary = runSignInDualSlotKek(args.host);
		process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
		if (summary.verdict === 'FAIL') {
			process.exitCode = 1;
		}
	} catch (error) {
		process.stderr.write(
			`sign-in-dual-slot-kek failed: ${error instanceof Error ? error.message : String(error)}\n`,
		);
		process.exitCode = 1;
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	main();
}
