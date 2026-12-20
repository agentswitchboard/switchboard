// Disable Zod's JIT before constructing any browser schema.
import '#sign-in-core/pages/islands/zod-without-jit';
import { DeviceApprovalFrame } from '@agent-collaboration/switchboard-auth-ui/ceremony';
import type { ReactElement } from 'react';

import { personLinkCallPorts } from '#sign-in-core/pages/islands/browser-person-link-ports';
import { verifySecondFactor } from '#sign-in-core/pages/islands/browser-second-factor';
import { DeviceApproval } from '#sign-in-core/pages/islands/device-approval';
import { mountPageIslands } from '#sign-in-core/pages/islands/mount-page-islands';
import { confirmBrowserPasskey } from '#sign-in-core/pages/islands/passkey-step-up';
import type { SignInIslandState } from '#sign-in-core/pages/islands/sign-in-island-state';

export function renderDeviceIsland(state: SignInIslandState): ReactElement | null {
	if (state.kind !== 'device-approval') return null;
	return (
		<DeviceApprovalFrame>
			<DeviceApproval
				state={state.device}
				{...(state.appOrigin === undefined ? {} : { appOrigin: state.appOrigin })}
				organizationName={state.navigation.activeOrganization.organizationName}
				mode={{
					kind: 'interactive',
					personLink: personLinkCallPorts,
					onNavigateMachineCode: (userCode: string): void =>
						location.assign('/device?user_code=' + encodeURIComponent(userCode)),
					onSessionEnded: (path: string): void => location.assign(path),
					confirmPasskey: confirmBrowserPasskey,
					verifyAppCode: (code): Promise<boolean> => verifySecondFactor({ factor: 'app', code }),
					verifyRecoveryCode: (code): Promise<boolean> =>
						verifySecondFactor({ factor: 'recovery', code }),
				}}
			/>
		</DeviceApprovalFrame>
	);
}

export { unmountPageIslands as unmountSignInIslands } from '#sign-in-core/pages/islands/mount-page-islands';

export function mountSignInIslands(page: Document): void {
	mountPageIslands(page, renderDeviceIsland);
}
