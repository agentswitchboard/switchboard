import { expect, it } from 'vitest';

import {
	fleetPermissionPolicy,
	fleetPermissionsForRole,
} from '#sign-in-core/better-auth/fleet-permission-policy';
import { canonicalJsonSha256Hex } from '#sign-in-core/contracts/canonical-json';
import { fleetPermissionPolicyDigest } from '#sign-in-core/organizations/fleet-permission-policy-digest';

it('the pinned digest is the SHA-256 of the canonical policy, so a changed mapping cannot keep it', async (): Promise<void> => {
	await expect(canonicalJsonSha256Hex(globalThis.crypto, fleetPermissionPolicy)).resolves.toBe(
		fleetPermissionPolicyDigest,
	);
});

it('owners hold all fourteen Fleet permissions and members hold none', (): void => {
	// Sign-in D13 reserves engine repair and audit access for owners.
	expect(fleetPermissionsForRole('owner')).toEqual([
		'approval:decide',
		'machine:enroll',
		'machine:revoke',
		'machine:setTokenLifetime',
		'organization:readAudit',
		'organization:repairWork',
		'organization:view',
		'workspace:create',
		'workspace:discover',
		'workspace:joinAny',
		'workspace:manageOrgSettings',
		'workspaceAdmin:allowMachine',
		'workspaceAdmin:removeSession',
		'workspaceAdmin:withdrawMachine',
	]);
	expect(fleetPermissionsForRole('member')).toEqual([]);
	expect(fleetPermissionsForRole('admin')).toBeNull();
});
