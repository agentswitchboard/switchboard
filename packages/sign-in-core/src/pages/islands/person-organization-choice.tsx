/** @jsxImportSource react */
import { OrganizationChooserView } from '@agent-collaboration/switchboard-auth-ui/ceremony';
import * as React from 'react';

import type { OrganizationChoice } from '#sign-in-core/contracts/organization-membership';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

interface OrganizationChoiceBrowser {
	readonly setActive: (organizationId: string) => Promise<{ readonly ok: boolean }>;
	readonly replace: () => void;
	readonly showRefusal?: () => void;
}

const organizationSwitchRefusedKey = 'switchboard:org-switch-refused';
export const organizationSwitchRefusedWords = 'That organization isn’t available.';

/** The tab's session storage, or null where the browser restricts it. */
export function browserSessionStorage(): Pick<
	Storage,
	'getItem' | 'setItem' | 'removeItem'
> | null {
	try {
		return window.sessionStorage;
	} catch {
		return null;
	}
}

/**
 * Remembers a refused switch across the reload every switch ends in, so the next page can say
 * so. Restricted storage only loses the notice; the switch itself is unaffected.
 */
export function rememberOrganizationSwitchRefusal(storage: Pick<Storage, 'setItem'> | null): void {
	try {
		storage?.setItem(organizationSwitchRefusedKey, '1');
	} catch {
		// Storage full or blocked: the reload still shows the authoritative state.
	}
}

/** Reads and clears the remembered refusal: true at most once per refusal. */
export function takeOrganizationSwitchRefusal(
	storage: Pick<Storage, 'getItem' | 'removeItem'> | null,
): boolean {
	if (storage === null) return false;
	try {
		const refused = storage.getItem(organizationSwitchRefusedKey) !== null;
		storage.removeItem(organizationSwitchRefusedKey);
		return refused;
	} catch {
		return false;
	}
}

/** A switch's response cannot establish the stored choice. Every ending reads it back. */
export async function switchPersonOrganization(
	organizationId: string,
	browser: OrganizationChoiceBrowser,
): Promise<void> {
	try {
		const response = await browser.setActive(organizationId);
		if (!response.ok) browser.showRefusal?.();
	} catch {
		// A lost response may follow a committed switch. The page render decides.
	} finally {
		browser.replace();
	}
}

export function setActivePersonOrganization(organizationId: string): Promise<Response> {
	return fetch('/api/auth/organization/set-active', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ organizationId }),
	});
}

export function PersonOrganizationChoice(props: {
	readonly choices: readonly OrganizationChoice[];
	readonly activeOrganizationId: OrganizationId | null;
	readonly embedded?: boolean;
	readonly footerSlot?: React.ReactNode;
}): React.ReactElement {
	const [pending, setPending] = React.useState(false);
	const [error, setError] = React.useState<string | null>(() =>
		takeOrganizationSwitchRefusal(browserSessionStorage()) ? organizationSwitchRefusedWords : null,
	);
	const pendingReference = React.useRef(false);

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
