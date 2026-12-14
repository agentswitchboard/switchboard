/** @jsxImportSource react */
import {
	LinkedAccountsSection,
	type LinkableProvider,
	type LinkedAccountRow,
} from '@agent-collaboration/switchboard-auth-ui/admin';
import type { ReactNode, ReactElement } from 'react';

export type { LinkableProvider, LinkedAccountRow };

export function LinkedAccountsCard(props: {
	readonly rows: Readonly<Record<LinkableProvider, LinkedAccountRow>>;
	readonly link?: (provider: LinkableProvider) => void;
	readonly stepUp?: ReactNode;
	readonly failure?: string | null;
}): ReactElement {
	return (
		<LinkedAccountsSection
			rows={props.rows}
			{...(props.link === undefined ? {} : { onLink: props.link })}
			{...(props.stepUp === undefined ? {} : { stepUpSlot: props.stepUp })}
			{...(props.failure === undefined ? {} : { failureMessage: props.failure })}
		/>
	);
}

const allLoading: Readonly<Record<LinkableProvider, LinkedAccountRow>> = {
	github: { kind: 'loading' },
	google: { kind: 'loading' },
};

export function LinkedAccountsFallback(): ReactElement {
	return <LinkedAccountsCard rows={allLoading} />;
}
