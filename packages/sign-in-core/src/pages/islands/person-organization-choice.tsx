import * as React from 'react';

import {
	OrganizationChooserCard,
	type OrganizationChooserCardProps,
} from '#sign-in-core/pages/person-organization-choice';

interface OrganizationChoiceBrowser {
	readonly setActive: (organizationId: string) => Promise<{ readonly ok: boolean }>;
	readonly replace: () => void;
	readonly showRefusal?: () => void;
}

const organizationSwitchRefusedKey = 'switchboard:org-switch-refused';
export const organizationSwitchRefusedWords = "That organization isn't available";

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

export function PersonOrganizationChoice(
	props: Pick<OrganizationChooserCardProps, 'choices' | 'activeOrganizationId'>,
): React.ReactElement {
	const [pending, setPending] = React.useState(false);
	const pendingReference = React.useRef(false);
	React.useEffect(() => {
		if (!takeOrganizationSwitchRefusal(browserSessionStorage())) return;
		// The chooser's status line is the server page's own, outside this island.
		const status = document.getElementById('status');
		if (status !== null) status.textContent = organizationSwitchRefusedWords;
	}, []);
	function submit(event: React.FormEvent<HTMLFormElement>): void {
		event.preventDefault();
		if (pendingReference.current) return;
		const submitter = event.nativeEvent instanceof SubmitEvent ? event.nativeEvent.submitter : null;
		if (!(submitter instanceof HTMLButtonElement) || submitter.value.length === 0) return;
		pendingReference.current = true;
		setPending(true);
		void switchPersonOrganization(submitter.value, {
			setActive: setActivePersonOrganization,
			replace: (): void => location.replace(location.href),
			showRefusal: (): void => {
				const status = document.getElementById('status');
				if (status !== null) status.textContent = organizationSwitchRefusedWords;
				rememberOrganizationSwitchRefusal(browserSessionStorage());
			},
		});
	}
	return <OrganizationChooserCard {...props} pending={pending} onSubmit={submit} />;
}
