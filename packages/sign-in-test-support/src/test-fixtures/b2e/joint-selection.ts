import type { MachineLoginConfiguration } from '@agent-collaboration/sign-in-core/better-auth';

import {
	jointArtifactsDirectory,
	jointCentralCheckoutDirectory,
	jointCentralNode,
	jointCentralPin,
} from '#sign-in-test-support/test-fixtures/b2e/joint-central-pins';
import type { JointFixture } from '#sign-in-test-support/test-fixtures/b2e/joint-fixture';
import { startJointNode } from '#sign-in-test-support/test-fixtures/b2e/joint-node-central';
import { startJointWorkerd } from '#sign-in-test-support/test-fixtures/b2e/joint-workerd-central';
import type { NodeCapabilityRecordingOption } from '#sign-in-test-support/test-fixtures/node-auth-proof-host';

/** The sign-in host this run selected; B2e pairs it with real central on the same runtime. */
export const jointHost: 'node' | 'cloudflare' =
	process.env.SIGN_IN_TEST_HOST === 'node' ? 'node' : 'cloudflare';

/** The central commit the selected host's B2e pairing runs: workerd and native are pinned apart. */
export const jointCentralCommit: string =
	jointHost === 'cloudflare' ? jointCentralPin.workerd.commit : jointCentralPin.commit;

/**
 * Whether this run selected B2e: the native launcher's artifacts are named. A selected workerd
 * run without the pinned checkout or Node fails at start; it never skips.
 */
export const jointSelected: boolean = jointArtifactsDirectory() !== null;

/** The B2e pairing for the selected host: Node with Tokio central, or workerd with workerd central. */
export async function startSelectedJoint(props: {
	readonly authenticatorClock: { readonly now: () => number };
	readonly machineLogin?: Omit<MachineLoginConfiguration, 'linkUrlTemplate'>;
	/** Node only: the harness refuses capability recording on the workerd host. */
	readonly nodeCapabilityRecording?: NodeCapabilityRecordingOption;
}): Promise<JointFixture> {
	const machineLogin = props.machineLogin === undefined ? {} : { machineLogin: props.machineLogin };
	return jointHost === 'node'
		? startJointNode({
				artifactsDirectory: jointArtifactsDirectory() ?? '',
				authenticatorClock: props.authenticatorClock,
				...machineLogin,
				...(props.nodeCapabilityRecording === undefined
					? {}
					: { nodeCapabilityRecording: props.nodeCapabilityRecording }),
			})
		: startJointWorkerd({
				checkoutDirectory: jointCentralCheckoutDirectory() ?? '',
				node: jointCentralNode() ?? '',
				authenticatorClock: props.authenticatorClock,
				...machineLogin,
			});
}
