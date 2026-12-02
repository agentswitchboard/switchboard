/** Proves device approval and denial, atomic machine refresh and generated lifecycles on both hosts. Use --help.
 * Input: --commit <local commit>; --flows/--checks override selections (see --help).
 * Run from the repository root: pnpm exec tsx scripts/verify-auth/machine-login.ts --commit <sha>
 * Requires frozen-install/build tools and pinned Chromium. Reports both hosts and exits nonzero on failure.
 */
import { verificationMain } from './verification-cli';
process.exitCode = await verificationMain('machine-login', process.argv.slice(2));
