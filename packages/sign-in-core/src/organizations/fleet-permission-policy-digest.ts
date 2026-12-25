/**
 * T15: SHA-256 of the RFC 8785 serialization of the role → Fleet permission policy
 * (`fleetPermissionPolicy` at the Better Auth boundary). Pinned so every process names its
 * loaded mapping without awaiting a hash; the policy's unit test recomputes it, so a changed
 * mapping cannot ship under this digest. New organization fences start with the loaded
 * digest. Issuance refuses existing fences stamped with a different digest.
 */
export const fleetPermissionPolicyDigest =
	'67f542ffab7df73c1a462ca44fbb5b15899ee56bafd96b432246c6e7cf33370a';
