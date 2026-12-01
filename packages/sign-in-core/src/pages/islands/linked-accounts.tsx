/** @jsxImportSource react */
import { GitHubIcon, GoogleIcon } from '@agent-collaboration/auth-ui/icons';
import {
	Alert,
	AlertDescription,
	Badge,
	Button,
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
	Spinner,
} from '@agent-collaboration/tool-access-ui/server';
import * as React from 'react';
import { z } from 'zod';

/** The sign-in providers a person can link, in the order the card lists them. */
const linkableProviders = [
	{ id: 'github', name: 'GitHub', Icon: GitHubIcon },
	{ id: 'google', name: 'Google', Icon: GoogleIcon },
] as const;
export type LinkableProvider = (typeof linkableProviders)[number]['id'];

/** What one provider row shows. */
export type LinkedAccountRow =
	| { readonly kind: 'loading' }
	| { readonly kind: 'connected' }
	| { readonly kind: 'linkable'; readonly linking: boolean; readonly disabled: boolean }
	| { readonly kind: 'unavailable' };

/**
 * The card on `/me`, shared by the server's fallback and the browser island so both have the
 * same height: each row is fixed height whatever it shows.
 */
export function LinkedAccountsCard(props: {
	readonly rows: Readonly<Record<LinkableProvider, LinkedAccountRow>>;
	readonly link?: (provider: LinkableProvider) => void;
	readonly failure?: string | null;
}): React.ReactElement {
	return (
		<Card className="border-border bg-card">
			<CardHeader>
				<CardTitle>
					<h2>Linked accounts</h2>
				</CardTitle>
				<CardDescription>Sign in with any provider linked here.</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-3">
				<ul aria-label="Linked accounts" className="flex flex-col divide-y divide-border-subtle">
					{linkableProviders.map(({ id, name, Icon }) => {
						const row = props.rows[id];
						return (
							<li key={id} className="flex h-11 items-center justify-between gap-3">
								<span className="flex items-center gap-2 text-sm font-medium text-foreground">
									<Icon aria-hidden="true" className="size-4" />
									{name}
								</span>
								<LinkedAccountRowAction name={name} row={row} link={(): void => props.link?.(id)} />
							</li>
						);
					})}
				</ul>
				{props.failure !== undefined && props.failure !== null && (
					<Alert role="alert" variant="destructive">
						<AlertDescription>{props.failure}</AlertDescription>
					</Alert>
				)}
			</CardContent>
		</Card>
	);
}

function LinkedAccountRowAction(props: {
	readonly name: string;
	readonly row: LinkedAccountRow;
	readonly link: () => void;
}): React.ReactElement {
	switch (props.row.kind) {
		case 'loading':
			return (
				<span
					role="status"
					aria-label={`Checking ${props.name}`}
					className="inline-block h-7 w-24 animate-pulse rounded-md bg-muted"
				/>
			);
		case 'connected':
			return (
				<Badge variant="outline" className="border-success/50 bg-success/10 text-success">
					Connected
				</Badge>
			);
		case 'unavailable':
			return <span className="text-xs text-muted-foreground">Unavailable</span>;
		case 'linkable':
			return (
				<Button type="button" variant="outline" disabled={props.row.disabled} onClick={props.link}>
					{props.row.linking && <Spinner />}
					{`Link ${props.name}`}
				</Button>
			);
		default:
			return props.row satisfies never;
	}
}

const allLoading: Readonly<Record<LinkableProvider, LinkedAccountRow>> = {
	github: { kind: 'loading' },
	google: { kind: 'loading' },
};

/** The server's fallback: the card as the island first renders it. */
export function LinkedAccountsFallback(): React.ReactElement {
	return <LinkedAccountsCard rows={allLoading} />;
}

/**
 * What the island reads from the browser, injected so tests can stand in for sign-in. The page's
 * island supplies the browser's own; this module also renders on the server, which has none.
 */
export interface LinkedAccountsPorts {
	readonly fetch: (input: string, init: RequestInit) => Promise<Response>;
	readonly assign: (url: string) => void;
}

/** Better Auth's account list; only the provider of each account matters here. */
const listedAccountsSchema = z.array(z.object({ providerId: z.string() }));
const linkRedirectSchema = z.object({ url: z.url() });

type AccountsView =
	| { readonly kind: 'loading' }
	| { readonly kind: 'listed'; readonly providers: ReadonlySet<string> }
	| { readonly kind: 'unavailable' };

const linkFailure = "Couldn't start linking that account. Try again.";

/**
 * Lists the person's linked sign-in providers and starts linking another. Linking leaves for the
 * provider and comes back to `/me`; sign-in never takes an ID token here.
 */
export function LinkedAccounts(props: { readonly ports: LinkedAccountsPorts }): React.ReactElement {
	const { ports } = props;
	const [accounts, setAccounts] = React.useState<AccountsView>({ kind: 'loading' });
	const [linking, setLinking] = React.useState<LinkableProvider | null>(null);
	const [failure, setFailure] = React.useState<string | null>(null);
	const mounted = React.useRef(true);

	React.useEffect(() => {
		mounted.current = true;
		void (async (): Promise<AccountsView> => {
			const response = await ports.fetch('/api/auth/list-accounts', {
				method: 'GET',
				credentials: 'same-origin',
			});
			if (!response.ok) return { kind: 'unavailable' };
			const listed = listedAccountsSchema.safeParse(await response.json());
			return listed.success
				? { kind: 'listed', providers: new Set(listed.data.map(({ providerId }) => providerId)) }
				: { kind: 'unavailable' };
		})()
			.catch((): AccountsView => ({ kind: 'unavailable' }))
			.then((view): void => {
				if (mounted.current) setAccounts(view);
			});
		return (): void => {
			mounted.current = false;
		};
	}, [ports]);

	async function link(provider: LinkableProvider): Promise<void> {
		if (linking !== null) return;
		setLinking(provider);
		setFailure(null);
		let url: string | null = null;
		try {
			const response = await ports.fetch('/api/auth/link-social', {
				method: 'POST',
				credentials: 'same-origin',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ provider, callbackURL: '/me' }),
			});
			const redirect = response.ok ? linkRedirectSchema.safeParse(await response.json()) : null;
			url = redirect?.success === true ? redirect.data.url : null;
		} catch {
			url = null;
		}
		if (!mounted.current) return;
		if (url === null) {
			setLinking(null);
			setFailure(linkFailure);
			return;
		}
		// The page is leaving for the provider; the row stays pending until it does.
		ports.assign(url);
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
			failure={failure}
		/>
	);
}
