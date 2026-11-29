import type {
	DeviceLoginDecision,
	DeviceLoginRefusal,
} from '#sign-in-core/central-link/generated/central-sign-in.gen';
import type { AssertWireType, WireTypesEqual } from '#sign-in-core/central-link/wire-type-equality';

type Approved = Extract<DeviceLoginDecision, { result: 'approved' }>;
type Refused = Extract<DeviceLoginDecision, { result: 'refused' }>;
type ApprovedFacts = Omit<Approved, 'result'>;

type EquivalentApproved = { result: 'approved' } & ApprovedFacts;
type OptionalTopLevel = Approved & { note?: string };
type OptionalNested = {
	result: 'refused';
	reason:
		| Exclude<DeviceLoginRefusal, { kind: 'secondFactorRequired' }>
		| { kind: 'secondFactorRequired'; withinSeconds: number; note?: string };
};
type OptionalUnionArm = (Approved & { note?: string }) | Refused;
type OptionalEnrollment = { result: 'approved' } & Omit<ApprovedFacts, 'enrollmentId'> & {
		enrollmentId?: Approved['enrollmentId'];
	};
type NotPermittedOnly = Extract<DeviceLoginRefusal, { kind: 'notPermitted' }>;
type ExtraTopLevelMatches = WireTypesEqual<Approved, OptionalTopLevel>;
type ExtraNestedMatches = WireTypesEqual<Refused, OptionalNested>;
type ExtraUnionArmMatches = WireTypesEqual<DeviceLoginDecision, OptionalUnionArm>;
type OptionalEnrollmentMatches = WireTypesEqual<Approved, OptionalEnrollment>;
type NotPermittedOnlyMatches = WireTypesEqual<DeviceLoginRefusal, NotPermittedOnly>;

export type WireEqualityControls = [
	AssertWireType<WireTypesEqual<Approved, EquivalentApproved>>,
	// @ts-expect-error An optional top-level field changes the exact keys.
	AssertWireType<ExtraTopLevelMatches>,
	// @ts-expect-error An optional field in a nested refusal changes the nested keys.
	AssertWireType<ExtraNestedMatches>,
	// @ts-expect-error An optional field in one decision arm changes the enclosing union.
	AssertWireType<ExtraUnionArmMatches>,
	// @ts-expect-error The producer's enrollment ID is required.
	AssertWireType<OptionalEnrollmentMatches>,
	// @ts-expect-error The producer refuses for more than one reason.
	AssertWireType<NotPermittedOnlyMatches>,
];
