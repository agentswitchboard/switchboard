import {
	mcpPortalCallPolicyDecision,
	mcpPortalCallRequiresApproval,
	resolveMcpPortalProfile,
} from '@agent-collaboration/tool-access/authorization';
import { describe, expect, it } from 'vitest';

const portalConfig = {
	profiles: {
		builder: {
			namespaces: {
				linear: {
					calls: {
						withoutApproval: { allow: ['viewer'], deny: [] },
						requiresApproval: { allow: ['delete_issue'], deny: [] },
					},
					tools: { allow: '*', deny: [] },
				},
			},
		},
	},
} satisfies Parameters<typeof resolveMcpPortalProfile>[0];

describe('mcpPortalCallRequiresApproval', () => {
	const profile = resolveMcpPortalProfile(portalConfig, 'builder');

	it('fails closed for untrusted namespaces and missing annotations', () => {
		expect(
			mcpPortalCallPolicyDecision(profile, {
				namespace: 'github',
				toolName: 'delete_issue',
			}),
		).toEqual({ kind: 'blocked' });
		expect(
			mcpPortalCallRequiresApproval(profile, {
				namespace: 'linear',
				toolName: 'delete_issue',
			}),
		).toBe(true);
	});

	it('allows explicitly allowlisted tools and trusted read-only annotations', () => {
		expect(
			mcpPortalCallRequiresApproval(profile, {
				namespace: 'linear',
				toolName: 'viewer',
			}),
		).toBe(false);
		expect(
			mcpPortalCallPolicyDecision(profile, {
				namespace: 'linear',
				toolName: 'list_issues',
			}),
		).toEqual({ kind: 'blocked' });
	});
});
