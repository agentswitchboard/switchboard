/** @jsxImportSource react */
import {
	CliContinuationView,
	CreateOrganizationView,
	FactorSetupView,
	FleetSetupRetryView,
	OwnerReadyView,
	RecoveryCodesView,
	StepUpConfirmationView,
	type OwnerReadyDestination,
	type StepUpPendingMethod,
} from '@agent-collaboration/switchboard-auth-ui/ceremony';
import {
	BrandMark,
	buttonVariants,
	CeremonyFrame,
	Spinner,
	toast,
} from '@agent-collaboration/switchboard-ui';
import { ArrowLeftIcon, CheckCircle2Icon } from 'lucide-react';
import * as React from 'react';
import { z } from 'zod';

import { ownerReadyLocation } from '#sign-in-core/pages/factor-management-cards';
import { browserHasWebAuthn } from '#sign-in-core/pages/islands/passkey-step-up';
import { PersonOrganizationChoice } from '#sign-in-core/pages/islands/person-organization-choice';
import type { SignInIslandState } from '#sign-in-core/pages/islands/sign-in-island-state';
import {
	factorStepPending,
	organizationSetupPendingMessage,
	organizationTaskOf,
	signInFlowSteps,
} from '#sign-in-core/pages/owner-page';

type OwnerReadyState = Extract<SignInIslandState, { readonly kind: 'owner-ready' }>;

const factorEnableResponseSchema = z.object({
	totpURI: z.string().startsWith('otpauth://totp/'),
	backupCodes: z.array(z.string().min(1)).min(1),
});

const organizationCreateErrorSchema = z
	.object({
		code: z.string().optional(),
	})
	.catch({});

const ownerBootstrapResponseSchema = z.object({
	kind: z.string(),
});

const retryProvisioningResponseSchema = z.object({
	kind: z.string(),
});

function FleetSetupRetryCard(props: {
	readonly organizationId: string;
	readonly initialState: 'settingUp' | 'ready';
}): React.ReactElement {
	const [ready, setReady] = React.useState(props.initialState === 'ready');
	const [message, setMessage] = React.useState(
		props.initialState === 'ready' ? 'Ready' : organizationSetupPendingMessage,
	);
	const [retrying, setRetrying] = React.useState(false);

	async function handleRetry(): Promise<void> {
		if (retrying) return;
		setRetrying(true);
		try {
			const response = await fetch('/api/auth/organization/retry-provisioning', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ organizationId: props.organizationId }),
			});
			const parsed = retryProvisioningResponseSchema.safeParse(
				await response.json().catch((): null => null),
			);
			if (response.ok && parsed.success && parsed.data.kind === 'ready') {
				setReady(true);
				setMessage('Ready');
			} else {
				setMessage(
					"Switchboard still hasn't finished setting up your organization. Try again shortly.",
				);
			}
		} catch {
			setMessage("Switchboard couldn't be reached. Try again shortly.");
		} finally {
			setRetrying(false);
		}
	}

	return (
		<FleetSetupRetryView
			organizationId={props.organizationId}
			message={message}
			ready={ready}
			retrying={retrying}
			onRetry={(): void => {
				void handleRetry();
			}}
		/>
	);
}

/**
 * A signed-in browser person with nothing left to do on `/owner-ready` (no factor step, no
 * organization to choose or create, no CLI to continue, fleet setup not pending) goes straight to
 * Approvals instead of a page of destination buttons.
 */
export function ownerReadyGoesStraightToApprovals(state: OwnerReadyState): boolean {
	return (
		state.showNavigationLink &&
		!state.noOrganization &&
		state.resume === null &&
		!state.selectionRequired &&
		!state.createOrganization &&
		state.factorPage !== 'enroll-app' &&
		state.factorPage !== 'confirm' &&
		(state.organizationSetup === undefined || state.organizationSetup.state === 'ready')
	);
}

/** Shown for the moment before `/approvals` loads; the link covers a navigation that stalls. */
function OpeningApprovalsStatus(): React.ReactElement {
	return (
		<CeremonyFrame>
			<div data-owner-ready-redirect="/approvals" className="flex flex-1 flex-col gap-6">
				<BrandMark />
				<div
					role="status"
					aria-live="polite"
					className="flex items-center gap-2 text-sm text-muted-foreground"
				>
					<Spinner />
					<span>Opening Approvals…</span>
				</div>
				<div className="flex">
					<a href="/approvals" className={buttonVariants({ variant: 'secondary' })}>
						<CheckCircle2Icon className="size-3.5" aria-hidden="true" />
						<span>Open Approvals</span>
					</a>
				</div>
			</div>
		</CeremonyFrame>
	);
}

export function OwnerReadyRouteView(props: {
	readonly state: OwnerReadyState;
	readonly onAddPasskey: () => Promise<boolean>;
	readonly onConfirmPasskey: () => Promise<boolean>;
	readonly onVerifyAppCode: (code: string) => Promise<boolean>;
	readonly onVerifyRecoveryCode: (code: string) => Promise<boolean>;
	/** Replaces the page's location (default `location.replace`); injected so tests observe it. */
	readonly replaceLocation?: (path: string) => void;
	/** Whether this browser can use a passkey (default `browserHasWebAuthn()`); injected for tests. */
	readonly webAuthnAvailable?: boolean;
}): React.ReactElement {
	const { state, replaceLocation } = props;
	const targetOwnerReady = ownerReadyLocation(
		state.resume,
		state.deviceUserCode,
		state.approvalRequestId,
	);
	const [factorTab, setFactorTab] = React.useState<'passkey' | 'totp'>('totp');
	const [enrollment, setEnrollment] = React.useState<{
		readonly totpURI: string;
		readonly setupKey: string;
		readonly backupCodes: readonly string[];
	} | null>(null);
	const [savedCodesStep, setSavedCodesStep] = React.useState<readonly string[] | null>(null);
	const [factorBusy, setFactorBusy] = React.useState(false);
	const [factorError, setFactorError] = React.useState<string | null>(null);
	const [orgPending, setOrgPending] = React.useState(false);
	const [orgError, setOrgError] = React.useState<string | null>(null);
	const [showConfirmAgain, setShowConfirmAgain] = React.useState(false);
	const [cliPending, setCliPending] = React.useState(false);
	const [cliError, setCliError] = React.useState<string | null>(null);
	const [cliInitialized, setCliInitialized] = React.useState(false);
	const [confirmMethod, setConfirmMethod] = React.useState<StepUpPendingMethod>(null);
	const [confirmError, setConfirmError] = React.useState<string | null>(null);
	const goesStraightToApprovals = ownerReadyGoesStraightToApprovals(state);

	React.useEffect((): void => {
		if (!goesStraightToApprovals) return;
		if (replaceLocation === undefined) location.replace('/approvals');
		else replaceLocation('/approvals');
	}, [goesStraightToApprovals, replaceLocation]);

	const organizationTask = organizationTaskOf(state);
	const factorPending = factorStepPending(state.factorPage);
	const steps =
		organizationTask !== 'none' &&
		state.factorPage !== 'hidden' &&
		!(organizationTask === 'choose' && factorPending)
			? signInFlowSteps(state.factorPage, organizationTask)
			: undefined;

	const fleetBanner =
		state.resumeProfile === 'fleet' ? (
			<p className="text-xs text-muted-foreground" data-fleet-cli-continuation="">
				You’re signing in to the codex-router CLI. It can use your Fleet permissions for the
				selected organization, including managing workspaces and answering approvals as the owner.
			</p>
		) : null;

	async function startTotpEnrollment(): Promise<void> {
		if (factorBusy) return;
		setFactorBusy(true);
		setFactorError(null);
		try {
			const response = await fetch('/api/auth/two-factor/enable', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ method: 'totp' }),
			});
			if (response.status === 429) {
				setFactorError('Wait a minute before trying again.');
				return;
			}
			if (!response.ok) {
				setFactorError('Authenticator setup was refused. Try again.');
				return;
			}
			const parsed = factorEnableResponseSchema.safeParse(await response.json());
			if (!parsed.success) {
				setFactorError('Authenticator setup is unavailable.');
				return;
			}
			const secret = new URL(parsed.data.totpURI).searchParams.get('secret') ?? '';
			setEnrollment({
				totpURI: parsed.data.totpURI,
				setupKey: secret,
				backupCodes: parsed.data.backupCodes,
			});
			setFactorTab('totp');
		} catch {
			setFactorError('Authenticator setup is unavailable.');
		} finally {
			setFactorBusy(false);
		}
	}

	async function handleVerifyTotp(code: string): Promise<void> {
		if (factorBusy) return;
		setFactorBusy(true);
		setFactorError(null);
		try {
			const ok = await props.onVerifyAppCode(code);
			if (!ok) {
				setFactorError('Invalid code');
				toast.error('Invalid code');
				return;
			}
			if (enrollment !== null) {
				setSavedCodesStep(enrollment.backupCodes);
			} else {
				location.assign(targetOwnerReady);
			}
		} catch {
			setFactorError('Confirmation failed. Try again.');
		} finally {
			setFactorBusy(false);
		}
	}

	async function handleEnrollPasskey(): Promise<void> {
		if (factorBusy) return;
		setFactorBusy(true);
		setFactorError(null);
		try {
			const ok = await props.onAddPasskey();
			if (!ok) {
				setFactorError(
					'Set up an authenticator app first, or confirm with your passkey and try again.',
				);
				return;
			}
			location.assign(targetOwnerReady);
		} catch {
			setFactorError('Passkey setup unavailable.');
		} finally {
			setFactorBusy(false);
		}
	}

	async function handleCreateOrganization(input: {
		readonly name: string;
		readonly slug: string;
	}): Promise<void> {
		if (orgPending) return;
		setOrgPending(true);
		setOrgError(null);
		setShowConfirmAgain(false);
		try {
			const response = await fetch('/api/auth/organization/create', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ name: input.name, slug: input.slug }),
			});
			if (!response.ok) {
				const failure = organizationCreateErrorSchema.parse(
					await response.json().catch((): null => null),
				);
				if (failure.code === 'SECOND_FACTOR_REQUIRED') {
					setShowConfirmAgain(true);
					setOrgError(
						'Your confirmation has expired. Confirm with your app again to create the organization.',
					);
					return;
				}
				setOrgError('Organization creation was refused');
				return;
			}
			location.reload();
		} catch {
			setOrgError('Organization creation unavailable');
		} finally {
			setOrgPending(false);
		}
	}

	async function handleContinueToCli(): Promise<void> {
		if (state.resumeProfile === 'web' && state.resume !== null) {
			location.assign(state.resume);
			return;
		}
		if (cliPending) return;
		setCliPending(true);
		setCliError(null);
		try {
			const response = await fetch('/api/auth/owner/bootstrap', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({}),
			});
			const body: unknown = await response.json().catch((): null => null);
			if (state.resumeProfile === 'fleet' && response.status === 403) {
				setCliError('Only the organization owner can continue to the codex-router CLI.');
				return;
			}
			if (!response.ok) {
				setCliError(
					state.resumeProfile === 'fleet'
						? 'Continuing to the codex-router CLI was refused. Try again from the CLI.'
						: 'Continuing to the management CLI was refused. Try again; if it keeps failing, start the sign-in again from the CLI.',
				);
				return;
			}
			const parsed = ownerBootstrapResponseSchema.safeParse(body);
			if (!parsed.success || parsed.data.kind !== 'complete') {
				setCliError('Owner bootstrap is incomplete');
				return;
			}
			if (state.resume !== null) {
				location.assign(state.resume);
			} else {
				setCliInitialized(true);
			}
		} catch {
			setCliError('Owner sign-in unavailable');
		} finally {
			setCliPending(false);
		}
	}

	if (savedCodesStep !== null) {
		return (
			<RecoveryCodesView
				codes={savedCodesStep}
				onContinue={(): void => {
					location.assign(targetOwnerReady);
				}}
				onCopy={(): void => {
					toast.success('Recovery codes copied');
				}}
			/>
		);
	}

	if (state.factorPage === 'enroll-app') {
		return (
			<FactorSetupView
				activeTab={factorTab}
				onTabChange={setFactorTab}
				totpUri={enrollment?.totpURI ?? ''}
				setupKey={enrollment?.setupKey ?? ''}
				{...(enrollment === null ? {} : { backupCodes: enrollment.backupCodes })}
				totpStarting={enrollment === null && factorBusy}
				totpPending={enrollment !== null && factorBusy}
				passkeyPending={factorBusy}
				errorMessage={factorError}
				{...(steps === undefined ? {} : { setupSteps: steps })}
				footer={fleetBanner}
				onAddPasskey={(): void => {
					void handleEnrollPasskey();
				}}
				onStartTotp={(): void => {
					void startTotpEnrollment();
				}}
				onVerifyTotp={(code): void => {
					void handleVerifyTotp(code);
				}}
				onCopySetupKey={(key): void => {
					void navigator.clipboard?.writeText(key);
					toast.success('Setup key copied');
				}}
			/>
		);
	}

	if (state.factorPage === 'confirm') {
		const runStepUp = (
			method: Exclude<StepUpPendingMethod, null>,
			action: () => Promise<boolean>,
		): void => {
			if (confirmMethod !== null) return;
			setConfirmMethod(method);
			setConfirmError(null);
			void action().then(
				(ok): void => {
					if (ok) {
						location.assign(targetOwnerReady);
						return;
					}
					setConfirmMethod(null);
					setConfirmError('Invalid code');
					toast.error('Invalid code');
				},
				(): void => {
					setConfirmMethod(null);
					setConfirmError('Confirmation failed. Try again.');
					toast.error('Confirmation failed. Try again.');
				},
			);
		};
		// A passkey only for a person who has one enrolled, in a browser that can use it; otherwise
		// the confirmation opens straight on the app code.
		const showPasskeyOption =
			state.hasEnrolledPasskey === true && (props.webAuthnAvailable ?? browserHasWebAuthn());
		return (
			<StepUpConfirmationView
				pendingMethod={confirmMethod}
				errorMessage={confirmError}
				showPasskeyOption={showPasskeyOption}
				onConfirmPasskey={(): void => {
					runStepUp('passkey', props.onConfirmPasskey);
				}}
				onConfirmAppCode={(code): void => {
					runStepUp('app', () => props.onVerifyAppCode(code));
				}}
				onConfirmRecoveryCode={(code): void => {
					runStepUp('recovery', () => props.onVerifyRecoveryCode(code));
				}}
				{...(steps === undefined ? {} : { setupSteps: steps })}
				footer={
					<div className="flex flex-col gap-3">
						{fleetBanner}
						{state.showNavigationLink ? (
							<div className="flex flex-col">
								<a href="/me" className={buttonVariants({ variant: 'ghost' })}>
									<ArrowLeftIcon className="size-3.5" aria-hidden="true" />
									<span>Security</span>
								</a>
							</div>
						) : null}
					</div>
				}
			/>
		);
	}

	if (state.selectionRequired) {
		return (
			<PersonOrganizationChoice
				choices={state.memberships}
				activeOrganizationId={state.activeOrganizationId}
				footerSlot={fleetBanner}
			/>
		);
	}

	if (state.createOrganization) {
		return (
			<CreateOrganizationView
				pending={orgPending}
				errorMessage={orgError}
				showConfirmAgain={showConfirmAgain}
				onConfirmAgain={(): void => {
					location.reload();
				}}
				{...(steps === undefined ? {} : { setupSteps: steps })}
				footer={fleetBanner}
				onSubmit={(input): void => {
					void handleCreateOrganization(input);
				}}
			/>
		);
	}

	if (state.resume !== null) {
		const activeOrgName =
			state.memberships.find((choice) => choice.organizationId === state.activeOrganizationId)
				?.organizationName ?? 'Switchboard';
		return (
			<CliContinuationView
				cliLabel={state.resumeProfile === 'fleet' ? 'codex-router CLI' : 'management CLI'}
				buttonLabel={
					state.resumeProfile === 'fleet'
						? 'Continue to codex-router CLI'
						: 'Continue to management CLI'
				}
				accountEmail={state.accountEmail ?? ''}
				organizationName={activeOrgName}
				organizationId={state.activeOrganizationId}
				pending={cliPending}
				fleetContinuation={state.resumeProfile === 'fleet'}
				statusMessage={cliError ?? (cliInitialized ? 'Owner CLI initialized.' : null)}
				statusTone={cliError !== null ? 'destructive' : 'info'}
				noticeMessage={
					state.resumeProfile === 'fleet'
						? 'You’re signing in to the codex-router CLI. It can use your Fleet permissions for the selected organization, including managing workspaces and answering approvals as the owner.'
						: null
				}
				extraContent={
					state.memberships.length > 1 ? (
						<PersonOrganizationChoice
							embedded
							choices={state.memberships}
							activeOrganizationId={state.activeOrganizationId}
						/>
					) : undefined
				}
				onContinueToCli={(): void => {
					void handleContinueToCli();
				}}
				onOpenInBrowser={(): void => {
					location.assign('/approvals');
				}}
			/>
		);
	}

	if (goesStraightToApprovals) {
		return <OpeningApprovalsStatus />;
	}

	// Still here: organization setup is pending or failed. Machine codes are entered on `/device`
	// from a machine login's link, so no destination points there.
	const destinations: OwnerReadyDestination[] = state.showNavigationLink
		? [
				{ href: '/approvals', label: 'Approvals', primary: true },
				...(state.showOrganizationAdmin
					? [{ href: '/organization-admin', label: 'Workspaces' }]
					: []),
				...(state.showPeopleLink ? [{ href: '/people', label: 'People' }] : []),
				{ href: '/me', label: 'Security' },
			]
		: [];

	return (
		<OwnerReadyView
			noOrganization={state.noOrganization}
			destinations={destinations}
			organizationSlot={
				state.memberships.length > 0 ? (
					<PersonOrganizationChoice
						embedded
						choices={state.memberships}
						activeOrganizationId={state.activeOrganizationId}
					/>
				) : undefined
			}
			setupSlot={
				state.organizationSetup !== undefined ? (
					<FleetSetupRetryCard
						organizationId={state.organizationSetup.organizationId}
						initialState={state.organizationSetup.state}
					/>
				) : undefined
			}
		/>
	);
}
