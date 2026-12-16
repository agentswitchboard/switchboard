import {
	Button,
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
	CeremonyFrame,
} from '@agent-collaboration/switchboard-ui';
import { ShieldIcon } from 'lucide-react';
import type { MouseEventHandler, ReactElement } from 'react';

export default function SignedInAppRefusal(props: {
	readonly onClick?: MouseEventHandler<HTMLAnchorElement>;
}): ReactElement {
	const recoveryLink = <a href="/me" role="link" onClick={props.onClick} />;
	const card = (
		<div className="mx-auto w-full max-w-lg px-4 py-10">
			<Card role="alert">
				<CardHeader>
					<CardTitle>This page is unavailable</CardTitle>
					<CardDescription>
						You do not have access to this page in the current organization, or the link is not
						valid.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<Button nativeButton={false} render={recoveryLink}>
						<ShieldIcon className="size-3.5" aria-hidden="true" />
						<span>Go to Security</span>
					</Button>
				</CardContent>
			</Card>
		</div>
	);
	return props.onClick ? card : <CeremonyFrame>{card}</CeremonyFrame>;
}
