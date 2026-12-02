import { BrandMark, CeremonyFrame } from '@agent-collaboration/switchboard-ui';
import type { ReactElement } from 'react';

import type { OAuthClientBootstrap } from '../contracts.js';
import { AccountPolicyView } from './oauth-account-policy-view.js';
import { ApprovalBootstrapView } from './oauth-approval-view.js';
import { OwnerIndexView } from './oauth-owner-index-view.js';
import { WaitingForAccessView } from './oauth-waiting-view.js';

export function OAuthConsentApp(props: { readonly bootstrap: OAuthClientBootstrap }): ReactElement {
	const { bootstrap } = props;
	return (
		<CeremonyFrame>
			<div data-sb-view="oauth-consent" className="flex flex-col gap-6">
				<BrandMark />
				{bootstrap.page === 'approval' ? (
					<ApprovalBootstrapView bootstrap={bootstrap} />
				) : bootstrap.page === 'account-policy' ? (
					<AccountPolicyView model={bootstrap.model} />
				) : bootstrap.page === 'owner-index' ? (
					<OwnerIndexView model={bootstrap.model} />
				) : (
					<WaitingForAccessView model={bootstrap.model} />
				)}
			</div>
		</CeremonyFrame>
	);
}
