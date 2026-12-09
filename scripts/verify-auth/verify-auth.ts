/** Verify Switchboard sign-in journeys against a target commit. Use --help.
 * Input: [people | organization | revision-fence] --commit <commit> [--flows <csv>] [--checks <csv>].
 * Run from the repository root: pnpm verify:sign-in --commit <sha> runs the five baseline local
 * journeys on cloudflare and node in a fresh temporary checkout; `people` runs the People receipt;
 * `organization` and `revision-fence` run the B2 evidence routes with a private --target-file.
 * Writes a private report.json and prints its path; exits non-zero when a journey fails.
 */
import { verificationMain } from './verification-cli';

const args = process.argv.slice(2);
const [journey] = args;
if (journey === 'organization' || journey === 'revision-fence') {
	const { runAuthVerification } =
		await import('../../packages/sign-in-test-support/src/test-fixtures/auth-verification-cli');
	process.exitCode = await runAuthVerification(args);
} else if (journey === 'people') {
	process.exitCode = await verificationMain('people', args.slice(1));
} else {
	process.exitCode = await verificationMain('all', args);
}
