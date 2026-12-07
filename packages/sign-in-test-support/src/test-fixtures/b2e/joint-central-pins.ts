import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { z } from 'zod';

/**
 * The central build B2e runs against serves people only over the person link (its signed admin
 * routes are gone), stores stamp facts, and provides a test-only launcher and workerd bridge
 * controls. Each artifact is pinned by SHA-256 and built from the commit below using its Cargo
 * and worker-build recipes. A run refuses other bytes, so its receipt identifies the build exercised.
 */
export const jointCentralPin = {
	commit: '22ad94f4973f0cbfd1abb8f347b6b6e7f93aaae3',
	branch: 'feat/m2b-del04-workspace-members',
	native: {
		/** `cargo build --locked -p codex-router-debug-hosts --features signin-test-support`. */
		launcher: {
			file: 'central_sign_in_launcher',
			acceptedBuilds: {
				// Built with the locked Cargo recipe above, then signed for direct execution
				// using codex-router/scripts/cargo_debug_signing_runner.sh --sign-only.
				signedForDirectExecution:
					'7bd37db099bc2784375992843917eff4bcbd9237bbee9d9c4ce9023295e0ad49',
			},
		},
	},
	workerd: {
		/**
		 * The workerd pairing stays on its proven `main` bundle set until Router DEL-04 PR #530 merges;
		 * the native launcher above exercises DEL-04 (`22ad94f49`). Bundles, lockfile and checkout HEAD
		 * are all checked against this one commit, never mixed with the native pin.
		 */
		commit: 'eea376f60257b2b082a6541443c7606b12cc4148',
		branch: 'main',
		/** Built in the pinned checkout by CI's lines (`ci.yml` 761-762); paths are checkout-relative. */
		bundles: {
			centralScript: {
				file: 'crates/collaboration-central-cloudflare/build-test-support/index.js',
				sha256: 'b07a713489e74950fc2499d82a2fcf5dc866dc562cdc9a0d10aee29ab42146d7',
			},
			centralWasm: {
				file: 'crates/collaboration-central-cloudflare/build-test-support/index_bg.wasm',
				sha256: 'ca2361e8f9650c400bc4e889bada22557500ac696b74b9bb69578fea66d37f53',
			},
			linkScript: {
				file: 'crates/collaboration-central-cloudflare/build-link-test-support/index.js',
				sha256: '904b7e4ce1399ada41c6c0b51b1e5475dd4fdea08b12ec6846efe97a14bf4882',
			},
			linkWasm: {
				file: 'crates/collaboration-central-cloudflare/build-link-test-support/index_bg.wasm',
				sha256: 'af35475c702e7c129f7c3f174e0de39bd8589bfe76169966cc863922e9ffdd52',
			},
		},
		/** Central's own bridge at the pinned commit; it starts `verification/targets/workerd-storage.ts`. */
		bridge: 'crates/collaboration-central-cloudflare/tests/support/workerd-bridge.mts',
		lockfileSha256: '5bc5e33dba27a2df56e737cf8a7626dc21ddea7f19976523f94f0c4fdb59fc55',
		miniflareVersion: '5.20261012.0-beta',
		workerdVersion: '1.20261012.1',
		/** `verification/package.json` engines. */
		nodeVersion: 'v26.11.1',
	},
} as const;

/** The artifacts directory holding the native launcher, when B2e is selected at all. */
export function jointArtifactsDirectory(): string | null {
	const directory = process.env.B2E_CENTRAL_ARTIFACTS;
	return directory === undefined || directory === '' ? null : directory;
}

async function sha256Of(filePath: string): Promise<string> {
	return createHash('sha256')
		.update(await readFile(filePath))
		.digest('hex');
}

/**
 * The native launcher, verified by hash against every accepted build. Throws on a missing file
 * or any other bytes, so a selected B2e run never skips or runs against an unpinned build.
 */
export async function requireJointLauncher(
	directory: string,
): Promise<{ readonly launcher: string; readonly launcherBuild: string }> {
	const { launcher } = jointCentralPin.native;
	const launcherPath = path.join(directory, launcher.file);
	const actual = await sha256Of(launcherPath);
	const launcherBuild = Object.entries(launcher.acceptedBuilds).find(
		([, sha256]) => sha256 === actual,
	)?.[0];
	if (launcherBuild === undefined)
		throw new Error(`B2e launcher ${launcher.file} is not a pinned build (${actual})`);
	// The receipt names the native build that actually ran.
	process.stderr.write(`B2e central launcher build: ${launcherBuild} (${actual})\n`);
	return { launcher: launcherPath, launcherBuild };
}

/** The codex-router checkout the workerd pairing runs central's bridge from. */
export function jointCentralCheckoutDirectory(): string | null {
	const directory = process.env.B2E_CENTRAL_CHECKOUT;
	return directory === undefined || directory === '' ? null : directory;
}

/** The Node that runs central's bridge, at the version `verification/` declares. */
export function jointCentralNode(): string | null {
	const executable = process.env.B2E_CENTRAL_NODE;
	return executable === undefined || executable === '' ? null : executable;
}

export interface JointCentralCheckout {
	readonly directory: string;
	readonly bridge: string;
	readonly node: string;
}

const runFile = promisify(execFile);
const packageVersionSchema = z.looseObject({ version: z.string() });

/**
 * Refuses any checkout other than the pinned commit with a clean tree (worker-build writes its
 * own ignore file into each bundle directory), the pinned bundles, lockfile, Miniflare and
 * workerd installed, and the declared Node, so a workerd receipt names exactly what ran.
 */
export async function requireJointCentralCheckout(props: {
	readonly directory: string;
	readonly node: string;
}): Promise<JointCentralCheckout> {
	const { directory } = props;
	const { workerd } = jointCentralPin;
	const head = (await runFile('git', ['-C', directory, 'rev-parse', 'HEAD'])).stdout.trim();
	if (head !== workerd.commit)
		throw new Error(`B2e central checkout is at ${head}, not the workerd-pinned ${workerd.commit}`);
	const changes = (await runFile('git', ['-C', directory, 'status', '--porcelain'])).stdout.trim();
	if (changes !== '') throw new Error('B2e central checkout has local changes');
	await Promise.all(
		Object.values(workerd.bundles).map(async (bundle) => {
			const actual = await sha256Of(path.join(directory, bundle.file));
			if (actual !== bundle.sha256)
				throw new Error(`B2e bundle ${bundle.file} is not the pinned build (${actual})`);
		}),
	);
	const verification = path.join(directory, 'verification');
	const lockfileSha256 = await sha256Of(path.join(verification, 'pnpm-lock.yaml'));
	if (lockfileSha256 !== workerd.lockfileSha256)
		throw new Error(`B2e verification lockfile is not the pinned one (${lockfileSha256})`);
	const installed = async (name: 'miniflare' | 'workerd'): Promise<string> =>
		packageVersionSchema.parse(
			JSON.parse(
				await readFile(path.join(verification, 'node_modules', name, 'package.json'), 'utf8'),
			),
		).version;
	const [miniflareVersion, workerdVersion] = await Promise.all([
		installed('miniflare'),
		installed('workerd'),
	]);
	if (miniflareVersion !== workerd.miniflareVersion)
		throw new Error(`B2e miniflare is ${miniflareVersion}, not the pinned build`);
	if (workerdVersion !== workerd.workerdVersion)
		throw new Error(`B2e workerd is ${workerdVersion}, not the pinned build`);
	const nodeVersion = (await runFile(props.node, ['--version'])).stdout.trim();
	if (nodeVersion !== workerd.nodeVersion)
		throw new Error(`B2e bridge Node is ${nodeVersion}, not ${workerd.nodeVersion}`);
	return { directory, bridge: path.join(directory, workerd.bridge), node: props.node };
}
