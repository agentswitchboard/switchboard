/** @jsxImportSource react */
import { OrganizationChooserView } from '@agent-collaboration/switchboard-auth-ui/ceremony';
import { useState, useRef, type ReactNode, type ReactElement } from 'react';

import type { OrganizationChoice } from '#sign-in-core/contracts/organization-membership';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

import {
	browserSessionStorage,
	organizationSwitchRefusedWords,
	rememberOrganizationSwitchRefusal,
	setActivePersonOrganization,
	switchPersonOrganization,
	takeOrganizationSwitchRefusal,
} from './organization-switch';
export {
	browserSessionStorage,
	organizationSwitchRefusedWords,
	rememberOrganizationSwitchRefusal,
	setActivePersonOrganization,
	switchPersonOrganization,
	takeOrganizationSwitchRefusal,
} from './organization-switch';
export function PersonOrganizationChoice(props: {
	readonly choices: readonly OrganizationChoice[];
	readonly activeOrganizationId: OrganizationId | null;
	readonly embedded?: boolean;
	readonly footerSlot?: ReactNode;
}): ReactElement {
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(() =>
		takeOrganizationSwitchRefusal(browserSessionStorage()) ? organizationSwitchRefusedWords : null,
	);
	const pendingReference = useRef(false);

	function handleChoose(organizationId: string): void {
		if (pendingReference.current) return;
		pendingReference.current = true;
		setPending(true);
		void switchPersonOrganization(organizationId, {
			setActive: setActivePersonOrganization,
			replace: (): void => location.replace(location.href),
			showRefusal: (): void => {
				setError(organizationSwitchRefusedWords);
				rememberOrganizationSwitchRefusal(browserSessionStorage());
			},
		});
	}

	return (
		<OrganizationChooserView
			choices={props.choices.map((choice) => ({
				organizationId: choice.organizationId,
				organizationName: choice.organizationName,
				role: choice.role,
			}))}
			activeOrganizationId={props.activeOrganizationId}
			embedded={props.embedded === true}
			pending={pending}
			errorMessage={error}
			{...(props.footerSlot === undefined ? {} : { footer: props.footerSlot })}
			onSelectOrganization={handleChoose}
		/>
	);
}
