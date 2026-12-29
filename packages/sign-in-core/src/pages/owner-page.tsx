import type { FactorPageState } from '#sign-in-core/better-auth/factor-enrollment-page';
import type { OwnerAuthorizationProfile } from '#sign-in-core/better-auth/minimal-owner-pages';
import type { SignInConfiguration } from '#sign-in-core/contracts/deployment-configuration';
import type { DeviceReturnToPath } from '#sign-in-core/contracts/device-continuation';
import type { OrganizationChoice } from '#sign-in-core/contracts/organization-membership';
import type { Uuid7 } from '#sign-in-core/contracts/sign-in-platform';
import type { OrganizationFleetState } from '#sign-in-core/organizations/organization-provisioning';
import type { SetupStep } from '#sign-in-core/pages/page-document';
import type { OrganizationId } from '#sign-in-core/storage/models/sign-in-store';

export interface OwnerPageProps {
	readonly ready: boolean;
	readonly continueLocation?: string;
	readonly deviceUserCode?: string;
	/** The validated `returnTo=/device` continuation; never set beside `deviceUserCode`. */
	readonly deviceReturnTo?: DeviceReturnToPath;
	/** The validated D118 `approval=` continuation, carried like `deviceUserCode`. */
	readonly approvalRequestId?: Uuid7;
	readonly configuration: SignInConfiguration;
	readonly resume: string | null;
	readonly resumeProfile?: OwnerAuthorizationProfile | undefined;
	readonly createOrganization?: boolean;
	readonly noOrganization?: boolean;
	readonly showNavigationLink?: boolean;
	readonly showOrganizationAdmin?: boolean;
	readonly showPeopleLink?: boolean;
	readonly showMachinesLink?: boolean;
	/** The selected organization's Fleet setup, shown to its owner (B2). */
	readonly organizationSetup?: {
		readonly organizationId: string;
		readonly state: OrganizationFleetState;
	};
	readonly factorPage?: FactorPageState;
	/**
	 * Read when `factorPage` is `confirm`, so the confirmation offers a passkey only when the person
	 * has one enrolled; a person with only an authenticator app goes straight to the app code.
	 */
	readonly passkeyOnlyStepUp?: boolean;
	readonly hasEnrolledPasskey?: boolean;
	readonly memberships?: readonly OrganizationChoice[];
	readonly selectionRequired: boolean;
	readonly activeOrganizationId?: OrganizationId | null;
}

export type OrganizationTask = 'create' | 'choose' | 'none';

export function organizationTaskOf(props: {
	readonly selectionRequired: boolean;
	readonly createOrganization?: boolean;
}): OrganizationTask {
	if (props.selectionRequired) return 'choose';
	return props.createOrganization === true ? 'create' : 'none';
}

export function factorStepPending(factorPage: FactorPageState): boolean {
	return factorPage === 'enroll-app' || factorPage === 'confirm';
}

export function signInFlowSteps(
	factorPage: FactorPageState,
	organizationTask: Exclude<OrganizationTask, 'none'>,
): readonly SetupStep[] {
	const factorConfirmed = factorPage === 'confirmed';
	const organizationTitle =
		organizationTask === 'create' ? 'Create your organization' : 'Choose your organization';
	const organizationVerb = organizationTask === 'create' ? 'create' : 'choose';
	return [
		{
			title: 'Your second factor',
			status: factorConfirmed ? 'done' : 'current',
		},
		{
			title: organizationTitle,
			status: factorConfirmed ? 'current' : 'upcoming',
			note:
				factorPage === 'confirm'
					? `Confirm your second factor first, then ${organizationVerb} your organization.`
					: `Set up your authenticator app first, then confirm its code to ${organizationVerb} your organization.`,
		},
	];
}

export function ownerPageTitle(props: {
	readonly ready: boolean;
	readonly factorPage?: FactorPageState;
	readonly selectionRequired: boolean;
	readonly createOrganization?: boolean;
}): string {
	if (!props.ready) return 'Sign-in';
	const factorPage = props.factorPage ?? 'hidden';
	const organizationTask = organizationTaskOf(props);
	if (organizationTask === 'create' && factorPage !== 'hidden') return 'Set up your account';
	if (organizationTask === 'choose') {
		if (factorStepPending(factorPage)) return 'Finish signing in';
		return 'Choose your organization';
	}
	switch (factorPage) {
		case 'enroll-app':
			return 'Set up your second factor';
		case 'confirm':
			return 'Confirm your changes';
		case 'confirmed':
		case 'hidden':
			return 'Your account';
		default:
			return factorPage satisfies never;
	}
}

export const organizationSetupPendingMessage =
	"Switchboard hasn't finished setting up your organization yet. If this doesn't change, try again.";
