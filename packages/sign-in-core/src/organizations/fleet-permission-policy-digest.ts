import { z } from 'zod';

export const fleetPermissionPolicyDigestSchema = z.string().regex(/^[0-9a-f]{128}$/u);

/**
 * T15: SHA-512 of the RFC 8785 serialization of the role → Fleet permission policy
 * (`fleetPermissionPolicy` at the Better Auth boundary). Pinned so every process names its
 * loaded mapping without awaiting a hash; the policy's unit test recomputes it, so a changed
 * mapping cannot ship under this digest. New organization fences start with the loaded
 * digest. Issuance refuses existing fences stamped with a different digest.
 */
export const fleetPermissionPolicyDigest =
	'cae0eb3716ec9729e3f61674ef53306e0ac7119f626d93e01ec205fd79d30d7bd1dcede94530a6b1c094d6d2dacfd1089a99941ac76db009911a24011ad2bf4d';
