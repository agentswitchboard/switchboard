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
import type * as React from 'react';

/**
 * The linked-accounts card as both the server and the browser draw it. Server-safe: it holds no
 * browser behavior, so the server's `/me` fallback can render it without the island's code.
 */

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
	/** Sign-in's confirmation, below the rows, shown only after a link asked for one. */
	readonly stepUp?: React.ReactNode;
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
				{props.stepUp}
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
