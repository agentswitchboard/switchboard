/** @jsxImportSource react */
import { Button, Field, FieldLabel, Input } from '@agent-collaboration/tool-access-ui/server';
import { KeyRound, ShieldCheck } from 'lucide-react';
import * as React from 'react';

import type { SecondFactorCode } from '#sign-in-core/pages/islands/organization-admin-calls';

type StepUpMethod = SecondFactorCode['factor'] | 'passkey';

export interface StepUpConfirmationProps {
	readonly verify: (factor: SecondFactorCode) => Promise<boolean>;
	/** Offered first when the browser can confirm with a passkey. */
	readonly confirmPasskey?: () => Promise<boolean>;
	readonly finish: (confirmed: boolean) => void;
}

const failedWords: Readonly<Record<StepUpMethod, string>> = {
	app: "That code wasn't accepted. Check the code and try again, or cancel.",
	recovery: "That code wasn't accepted. Check the code and try again, or cancel.",
	passkey: "Passkey confirmation didn't complete. Try again, use a code, or cancel.",
};

/**
 * Sign-in's own confirmation before central retries a change: a passkey where offered, an app
 * code, or a recovery code, with pending and inline error feedback. Nothing is sent to central
 * until one is accepted; cancel answers not confirmed.
 */
export function StepUpConfirmation(props: StepUpConfirmationProps): React.ReactElement {
	const [verifying, setVerifying] = React.useState<StepUpMethod | null>(null);
	const [error, setError] = React.useState('');
	const mounted = React.useRef(true);
	React.useEffect(() => {
		mounted.current = true;
		return (): void => {
			mounted.current = false;
		};
	}, []);
	const busy = verifying !== null;

	function confirmWith(method: StepUpMethod, confirmation: () => Promise<boolean>): void {
		if (busy) return;
		setError('');
		setVerifying(method);
		void confirmation().then(
			(confirmed): void => {
				if (!mounted.current) return;
				if (confirmed) {
					props.finish(true);
					return;
				}
				setVerifying(null);
				setError(failedWords[method]);
			},
			(): void => {
				if (!mounted.current) return;
				setVerifying(null);
				setError("Couldn't confirm right now. Try again, or cancel.");
			},
		);
	}
	function submitter(
		factor: SecondFactorCode['factor'],
	): (event: React.FormEvent<HTMLFormElement>) => void {
		return (event: React.FormEvent<HTMLFormElement>): void => {
			event.preventDefault();
			const code = new FormData(event.currentTarget).get('code');
			confirmWith(factor, () =>
				props.verify({ factor, code: typeof code === 'string' ? code : '' }),
			);
		};
	}
	const { confirmPasskey } = props;
	return (
		<section
			id="step-up"
			aria-labelledby="step-up-heading"
			aria-busy={busy}
			className="flex flex-col gap-3 rounded-lg border border-warning-border bg-input p-4"
		>
			<div className="flex items-center gap-2">
				<ShieldCheck aria-hidden="true" className="size-4 text-warning" />
				<h2 id="step-up-heading" className="text-sm font-semibold text-foreground">
					Confirm it's you
				</h2>
			</div>
			<p className="text-sm text-muted-foreground">
				Central needs a recent confirmation for this change.
			</p>
			{error !== '' && (
				<p id="step-up-error" role="alert" className="text-sm text-destructive">
					{error}
				</p>
			)}
			{confirmPasskey !== undefined && (
				<Button
					type="button"
					id="step-up-passkey"
					size="lg"
					disabled={busy}
					onClick={(): void => confirmWith('passkey', confirmPasskey)}
				>
					<KeyRound aria-hidden="true" data-icon="inline-start" />
					{verifying === 'passkey' ? 'Confirming…' : 'Confirm with passkey'}
				</Button>
			)}
			<form id="step-up-app" onSubmit={submitter('app')} className="flex flex-col gap-2">
				<Field>
					<FieldLabel htmlFor="step-up-app-code">App code</FieldLabel>
					<Input
						id="step-up-app-code"
						name="code"
						inputMode="numeric"
						autoComplete="one-time-code"
						disabled={busy}
						required
					/>
				</Field>
				<Button
					type="submit"
					variant={confirmPasskey === undefined ? 'default' : 'outline'}
					disabled={busy}
				>
					{verifying === 'app' ? 'Confirming…' : 'Confirm app'}
				</Button>
			</form>
			<form id="step-up-recovery" onSubmit={submitter('recovery')} className="flex flex-col gap-2">
				<Field>
					<FieldLabel htmlFor="step-up-recovery-code">Recovery code</FieldLabel>
					<Input
						id="step-up-recovery-code"
						name="code"
						autoComplete="off"
						disabled={busy}
						required
					/>
				</Field>
				<Button type="submit" variant="outline" disabled={busy}>
					{verifying === 'recovery' ? 'Confirming…' : 'Use recovery code'}
				</Button>
			</form>
			<Button
				type="button"
				id="step-up-cancel"
				variant="ghost"
				disabled={busy}
				onClick={(): void => props.finish(false)}
			>
				Cancel
			</Button>
		</section>
	);
}
