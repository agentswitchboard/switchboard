import { useState, useMemo, useSyncExternalStore, type ReactElement } from 'react';
import { z } from 'zod';

import {
	LinkedAccountsCard,
	type LinkableProvider,
	type LinkedAccountRow,
} from '#sign-in-core/pages/islands/linked-accounts-card';
import type { SecondFactorCode } from '#sign-in-core/pages/islands/organization-admin-calls';

import { DeferredStepUpConfirmation as StepUpConfirmation } from './deferred-step-up';
/** @jsxImportSource react */
import { createIslandStore, useConfirmationQueue, useMountedRef } from './island-subscriptions';

/**
 * What the island reads from the browser, injected so tests can stand in for sign-in. The page's
 * island supplies the browser's own.
 */
export interface LinkedAccountsPorts {
	readonly fetch: (input: string, init: RequestInit) => Promise<Response>;
	readonly assign: (url: string) => void;
	/** Sign-in's app-code or recovery-code confirmation; without it a stale factor ends the link. */
	readonly verifySecondFactor?: (factor: SecondFactorCode) => Promise<boolean>;
	readonly confirmPasskey?: () => Promise<boolean>;
}

/** Better Auth's account list; only the provider of each account matters here. */
const listedAccountsSchema = z.array(z.object({ providerId: z.string() }));
/**
 * Only a web address is followed: `javascript:` or `data:` would run on this page, not leave it.
 * Zod matches `protocol` against the scheme without its colon.
 */
const linkRedirectSchema = z.object({ url: z.url({ protocol: /^https?$/u }) });

type AccountsView =
	| { readonly kind: 'loading' }
	| { readonly kind: 'listed'; readonly providers: ReadonlySet<string> }
	| { readonly kind: 'unavailable' };

/** A refusal's code, as Better Auth's error body carries it; anything else reads as no code. */
const linkRefusalSchema = z.object({ code: z.string().optional() }).catch({});

/** What sign-in answered one request to start linking. */
type LinkStart =
	| { readonly kind: 'redirect'; readonly url: string }
	/** Sign-in needs a recent second factor first; nothing was started. */
	| { readonly kind: 'second-factor-required' }
	| { readonly kind: 'failed' };

const linkFailure = "Couldn't start linking that account. Try again.";
const linkNotConfirmed = 'Not confirmed; account linking was cancelled.';

async function startLink(
	ports: LinkedAccountsPorts,
	provider: LinkableProvider,
): Promise<LinkStart> {
	try {
		const response = await ports.fetch('/api/auth/link-social', {
			method: 'POST',
			credentials: 'same-origin',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ provider, callbackURL: '/me' }),
		});
		const body: unknown = await response.json().catch((): null => null);
		if (response.status === 403 && linkRefusalSchema.parse(body).code === 'SECOND_FACTOR_REQUIRED')
			return { kind: 'second-factor-required' };
		const redirect = response.ok ? linkRedirectSchema.safeParse(body) : null;
		return redirect?.success === true
			? { kind: 'redirect', url: redirect.data.url }
			: { kind: 'failed' };
	} catch {
		return { kind: 'failed' };
	}
}

/**
 * Lists the person's linked sign-in providers and starts linking another. Linking leaves for the
 * provider and comes back to `/me`; sign-in never takes an ID token here. When sign-in asks for a
 * recent second factor, the card shows sign-in's confirmation and, once confirmed, asks once more.
 */
export function LinkedAccounts(props: { readonly ports: LinkedAccountsPorts }): ReactElement {
	const { ports } = props;
	const [linking, setLinking] = useState<LinkableProvider | null>(null);
	const [failure, setFailure] = useState<string | null>(null);
	const mounted = useMountedRef();
	const { shown: stepUpShown, request, finish: finishConfirmation } = useConfirmationQueue();
	const listing = useMemo(
		() =>
			createIslandStore<AccountsView>({ kind: 'loading' }, (publish) => {
				void (async (): Promise<AccountsView> => {
					const response = await ports.fetch('/api/auth/list-accounts', {
						method: 'GET',
						credentials: 'same-origin',
					});
					if (!response.ok) return { kind: 'unavailable' };
					const listed = listedAccountsSchema.safeParse(await response.json());
					return listed.success
						? {
								kind: 'listed',
								providers: new Set(listed.data.map(({ providerId }) => providerId)),
							}
						: { kind: 'unavailable' };
				})()
					.catch((): AccountsView => ({ kind: 'unavailable' }))
					.then(publish);
				return () => {};
			}),
		[ports],
	);
	const accounts = useSyncExternalStore(
		listing.subscribe,
		listing.getSnapshot,
		listing.getSnapshot,
	);

	async function link(provider: LinkableProvider): Promise<void> {
		if (linking !== null) return;
		setLinking(provider);
		setFailure(null);
		let started = await startLink(ports, provider);
		if (started.kind === 'second-factor-required' && ports.verifySecondFactor !== undefined) {
			if (!mounted.current) return;
			const confirmed = await request();
			if (!mounted.current) return;
			if (!confirmed) {
				setLinking(null);
				setFailure(linkNotConfirmed);
				return;
			}
			// Sign-in refused the first before starting anything, so asking again starts one link.
			started = await startLink(ports, provider);
		}
		if (!mounted.current) return;
		if (started.kind !== 'redirect') {
			setLinking(null);
			setFailure(linkFailure);
			return;
		}
		// The page is leaving for the provider; the row stays pending until it does.
		ports.assign(started.url);
	}

	function rowFor(provider: LinkableProvider): LinkedAccountRow {
		switch (accounts.kind) {
			case 'loading':
			case 'unavailable':
				return { kind: accounts.kind };
			case 'listed':
				return accounts.providers.has(provider)
					? { kind: 'connected' }
					: { kind: 'linkable', linking: linking === provider, disabled: linking !== null };
			default:
				return accounts satisfies never;
		}
	}
	return (
		<LinkedAccountsCard
			rows={{ github: rowFor('github'), google: rowFor('google') }}
			link={(provider): void => {
				void link(provider);
			}}
			stepUp={
				stepUpShown && ports.verifySecondFactor !== undefined ? (
					<StepUpConfirmation
						verify={ports.verifySecondFactor}
						{...(ports.confirmPasskey === undefined
							? {}
							: { confirmPasskey: ports.confirmPasskey })}
						finish={finishConfirmation}
					/>
				) : null
			}
			failure={failure}
		/>
	);
}
