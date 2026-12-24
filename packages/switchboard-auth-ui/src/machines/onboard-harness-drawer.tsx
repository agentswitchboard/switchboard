import { Alert } from '@agent-collaboration/switchboard-ui/ui/alert';
import { Button, buttonVariants } from '@agent-collaboration/switchboard-ui/ui/button';
import { Input } from '@agent-collaboration/switchboard-ui/ui/input';
import { Select } from '@agent-collaboration/switchboard-ui/ui/select';
import {
	Sheet,
	SheetHeader,
	SheetContent,
	SheetDescription,
	SheetTitle,
} from '@agent-collaboration/switchboard-ui/ui/sheet';
import { Spinner } from '@agent-collaboration/switchboard-ui/ui/spinner';
import { cn } from 'cn';
import { useState, type ReactNode, type ReactElement, type FormEvent } from 'react';

import {
	PHASE_1_ONBOARDING_HARNESSES,
	ONBOARDING_METHODS_BY_HARNESS,
	type Phase1OnboardingHarnessKind,
	HARNESS_DISPLAY_LABELS,
	isPhase1OnboardingHarness,
	formatCountdownMs,
	isOnboardingMethodForHarness,
	type AccountHarnessKind,
	type OnboardingCeremonyState,
	type OnboardingMethod,
} from './machine-harnesses-schema';
import type { OpenOnboardHarnessInput } from './machine-harnesses-strip';

export interface OnboardHarnessDrawerProps extends OpenOnboardHarnessInput {
	readonly open: boolean;
	readonly onOpenChange: (open: boolean) => void;
	readonly ceremony: OnboardingCeremonyState;
	readonly stepUpSlot?: ReactNode;
	readonly beginDisabled?: boolean;
	readonly onCopyCode?: (code: string) => void;
	readonly onBeginCeremony: (input: {
		machineId: string;
		enrollmentId: string;
		harness: AccountHarnessKind;
		label: string;
		method: OnboardingMethod;
	}) => void;
	readonly onSubmitSecret: (input: { ceremonyId: string; secret: string }) => void;
	readonly onCancelCeremony: (ceremonyId: string) => void;
}
const secretLabels = {
	browserCodePaste: 'Browser authorization code',
	setupToken: 'Setup token',
	nativeApiKey: 'API key',
} satisfies Record<Exclude<OnboardingMethod, 'deviceCode'>, string>;

const methodNames = {
	deviceCode: 'OAuth (device code)',
	browserCodePaste: 'OAuth (browser code paste)',
	setupToken: 'Setup token',
	nativeApiKey: 'API key',
} satisfies Record<OnboardingMethod, string>;

function BeginOnboarding({
	machineId,
	enrollmentId,
	initialHarness,
	onBeginCeremony,
}: OnboardHarnessDrawerProps): ReactElement {
	const [selectedHarness, setHarness] = useState<Phase1OnboardingHarnessKind>(
		initialHarness && isPhase1OnboardingHarness(initialHarness) ? initialHarness : 'codex',
	);
	const methods = ONBOARDING_METHODS_BY_HARNESS[selectedHarness];
	const [selectedMethod, setMethod] = useState<OnboardingMethod>(methods[0]);
	const handleBegin = (event: FormEvent<HTMLFormElement>): void => {
		event.preventDefault();
		const fields = new FormData(event.currentTarget);
		const label = fields.get('label');
		if (typeof label !== 'string' || !label.trim()) return;
		onBeginCeremony({
			machineId,
			enrollmentId,
			harness: selectedHarness,
			method: selectedMethod,
			label: label.trim(),
		});
	};
	return (
		<form className="flex flex-col gap-4 text-sm" onSubmit={handleBegin}>
			<label className="flex flex-col gap-1.5">
				Harness
				<Select
					name="harness"
					value={selectedHarness}
					onChange={(event) => {
						const next = event.currentTarget.value;
						if (!isPhase1OnboardingHarness(next)) return;
						setHarness(next);
						if (!isOnboardingMethodForHarness(next, selectedMethod))
							setMethod(ONBOARDING_METHODS_BY_HARNESS[next][0]);
					}}
				>
					{PHASE_1_ONBOARDING_HARNESSES.map((harness: AccountHarnessKind): ReactElement => (
						<option key={harness} value={harness}>
							{HARNESS_DISPLAY_LABELS[harness]}
						</option>
					))}
				</Select>
			</label>
			<label className="flex flex-col gap-1.5">
				Profile label
				<Input name="label" required maxLength={128} pattern=".*\S.*" />
			</label>
			<label className="flex flex-col gap-1.5">
				Method
				<Select
					name="method"
					value={selectedMethod}
					onChange={(event) => {
						const next = event.currentTarget.value;
						if (isOnboardingMethodForHarness(selectedHarness, next)) setMethod(next);
					}}
				>
					{methods.map((method: OnboardingMethod): ReactElement => (
						<option key={method} value={method}>
							{methodNames[method]}
						</option>
					))}
				</Select>
			</label>
			<Button type="submit">Start onboarding</Button>
		</form>
	);
}

function CeremonyStage(props: OnboardHarnessDrawerProps): ReactElement {
	const { ceremony, machineLabel, onCopyCode, onSubmitSecret, onCancelCeremony } = props;
	switch (ceremony.kind) {
		case 'idle':
		case 'cancelled':
		case 'failed':
		case 'expired':
			return (
				<>
					{ceremony.kind === 'failed' || ceremony.kind === 'expired' ? (
						<Alert variant={ceremony.kind === 'failed' ? 'destructive' : 'warning'}>
							{ceremony.message}
						</Alert>
					) : null}
					{props.beginDisabled ? null : <BeginOnboarding {...props} />}
				</>
			);
		case 'requestingChallenge':
			return (
				<div role="status" className="flex items-center gap-2">
					<Spinner />
					Requesting signed Mac handoff challenge…
				</div>
			);
		case 'awaitingDeviceCode':
		case 'awaitingSecretInput': {
			const { expiresInMs, ceremonyId } = ceremony;
			const expired = expiresInMs !== null && expiresInMs <= 0;
			const expiry = (
				<p className="text-xs text-muted-foreground">
					{expiresInMs === null
						? 'Expiry time unavailable'
						: expired
							? 'Challenge expired'
							: `Expires in ${formatCountdownMs(expiresInMs)}`}
				</p>
			);
			const cancel = (
				<Button
					type="button"
					variant="secondary"
					onClick={(): void => onCancelCeremony(ceremonyId)}
				>
					Cancel
				</Button>
			);
			if (ceremony.kind === 'awaitingDeviceCode')
				return (
					<>
						<Alert role="status" variant="positive">
							<span className="wrap-anywhere whitespace-normal">
								Verified signing key for {machineLabel}.
							</span>
						</Alert>
						<p>Open the link below and enter this code to complete sign-in on your Mac.</p>
						<div className="flex flex-wrap items-center gap-2">
							<code className="font-mono text-2xl">{ceremony.userCode}</code>
							<Button
								variant="secondary"
								type="button"
								size="sm"
								disabled={!onCopyCode || expired}
								onClick={(): void => onCopyCode?.(ceremony.userCode)}
							>
								Copy code
							</Button>
						</div>
						<a
							href={ceremony.verificationUri}
							target="_blank"
							rel="noopener noreferrer"
							className="font-mono break-all underline"
						>
							{ceremony.verificationUri}
						</a>
						{expiry}
						{cancel}
					</>
				);
			return (
				<form
					className="flex flex-col gap-3"
					key={ceremonyId}
					onSubmit={(event: FormEvent<HTMLFormElement>): void => {
						event.preventDefault();
						const field = event.currentTarget.elements.namedItem('secret');
						if (!(field instanceof HTMLInputElement)) return;
						const secret = field.value;
						field.value = '';
						if (secret && !expired) onSubmitSecret({ ceremonyId, secret });
					}}
				>
					<Alert variant="info">{`Sealed end-to-end in your browser for ${machineLabel}. Switchboard Central never sees this secret.`}</Alert>
					{ceremony.method === 'browserCodePaste' && !expired ? (
						<>
							<p>Sign in on the page below, then paste the code it gives you.</p>
							<a
								className={cn(buttonVariants({ variant: 'secondary' }))}
								href={ceremony.authorizationUri}
								target="_blank"
								rel="noopener noreferrer"
							>
								Open sign-in page
							</a>
							<p className="text-xs text-muted-foreground wrap-anywhere">
								Opens {new URL(ceremony.authorizationUri).host}
							</p>
						</>
					) : null}
					{expiry}
					{ceremony.method === 'setupToken' && !expired ? (
						<p>
							On a computer with Claude Code, run{' '}
							<code className="font-mono">claude setup-token</code>, then paste the token it prints.
							This needs a Claude subscription.
						</p>
					) : null}
					<label className="flex flex-col gap-1.5">
						{secretLabels[ceremony.method]}
						<Input
							name="secret"
							type="password"
							required
							autoComplete="off"
							spellCheck={false}
							disabled={expired}
						/>
					</label>
					<Button type="submit" disabled={expired}>
						Seal &amp; send to Mac
					</Button>
					{cancel}
				</form>
			);
		}
		case 'sealing':
		case 'submitting':
			return (
				<Alert variant="info" role="status">
					<Spinner />
					<span>
						{ceremony.kind === 'sealing' ? 'Sealing in your browser' : 'Sending the sealed secret'}{' '}
						for {machineLabel}… Switchboard Central never sees this secret.
					</span>
				</Alert>
			);
		case 'completed':
			return (
				<>
					<Alert variant="positive">{`"${ceremony.profileLabel}" (${HARNESS_DISPLAY_LABELS[ceremony.harness]}) is ready on ${machineLabel}.`}</Alert>
					<Button type="button" onClick={(): void => props.onOpenChange(false)}>
						Done
					</Button>
				</>
			);
		default:
			return ceremony satisfies never;
	}
}

export function OnboardHarnessDrawer(props: OnboardHarnessDrawerProps): ReactElement {
	return (
		<Sheet open={props.open} onOpenChange={props.onOpenChange}>
			<SheetContent side="right">
				<SheetHeader>
					<SheetTitle>Onboard harness on {props.machineLabel}</SheetTitle>
					<SheetDescription>
						Mac only. Secrets are sealed end-to-end in your browser for this Mac.
					</SheetDescription>
				</SheetHeader>
				<div className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto text-sm wrap-anywhere">
					{props.stepUpSlot}
					{props.open ? (
						<CeremonyStage
							key={`${props.enrollmentId}:${props.initialHarness ?? 'codex'}`}
							{...props}
						/>
					) : null}
				</div>
			</SheetContent>
		</Sheet>
	);
}
