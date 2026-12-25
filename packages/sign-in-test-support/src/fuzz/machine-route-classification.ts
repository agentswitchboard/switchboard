import type { ReachableRouteGroup } from '#sign-in-test-support/fuzz/route-classification-types';

// Transcribed from the machine handlers and permanent host proof. A Mac dials central's own link
// (H1): sign-in serves none.
export const machineRouteGroups: readonly ReachableRouteGroup[] = [
	{
		method: 'GET',
		paths: ['/.well-known/fleet-login'],
		exposure: ['signed-out', 'member', 'owner'],
		requestParts: ['query'],
		documentedAnswers: [200, 400, 429],
		disclosure:
			'The configured public Router client identifier and HTTPS organization link template.',
		permittedRefusalEffects: ['none'],
		evidence: 'sign-in-http-handler.ts; machine-request-admission.host.e2e.test.ts',
	},
	{
		method: 'GET',
		paths: ['/device'],
		exposure: ['signed-out', 'member', 'owner'],
		requestParts: ['query'],
		documentedAnswers: [200, 303, 400, 403, 429],
		disclosure:
			'Sign-in or approval page. The pending list is limited to the permitted approver and active organization.',
		permittedRefusalEffects: ['none', 'expired-session-cleanup', 'cookie-delete'],
		evidence: 'device-approval-page.ts; machine-device-login.host.e2e.test.ts',
	},
	{
		method: 'POST',
		paths: ['/api/auth/device/code'],
		exposure: ['signed-out', 'member', 'owner', 'cli'],
		requestParts: ['form', 'json'],
		documentedAnswers: [200, 400, 401, 403, 415, 429],
		disclosure:
			'A device start returns the requesting client’s code pair and verification metadata. Only machine enrollment may include a complete verification URI.',
		permittedRefusalEffects: ['none'],
		evidence:
			'machine-login-plugin.ts; machine-device-response.ts; machine-device-login.host.e2e.test.ts',
	},
	{
		method: 'GET',
		paths: ['/api/auth/device'],
		exposure: ['owner'],
		requestParts: ['query'],
		documentedAnswers: [200, 400, 401, 403, 429],
		disclosure:
			'The matched device approval context for an authorized approver in the active organization.',
		permittedRefusalEffects: ['none', 'expired-session-cleanup', 'cookie-delete'],
		evidence:
			'machine-login-plugin.ts; machine-login-provider-context.ts; machine-device-response.ts',
	},
	{
		method: 'POST',
		paths: [
			'/api/auth/cli-device/lookup',
			'/api/auth/cli-device/approve',
			'/api/auth/cli-device/deny',
		],
		exposure: ['member', 'owner'],
		requestParts: ['json'],
		documentedAnswers: [200, 400, 401, 403, 409, 429],
		disclosure:
			'An authenticated manual code lookup returns review details to a member in the active organization, a switch prompt, or a machine code. Decisions return only their confirmation.',
		permittedRefusalEffects: ['none', 'expired-session-cleanup', 'cookie-delete'],
		evidence: 'person-cli-device-decisions.ts and person-cli-device-login.host.e2e.test.ts',
	},
	{
		method: 'POST',
		paths: ['/api/auth/machine-login/approve'],
		deviceDecisionRefusal: 'approve',
		exposure: ['owner'],
		requestParts: ['json'],
		documentedAnswers: [200, 400, 401, 403, 409, 415, 429],
		disclosure: 'Only the approved enrollment ID, display label and selected workspaces.',
		permittedRefusalEffects: ['none'],
		evidence:
			'machine-device-decisions.ts; machine-device-response.ts; machine-decision-claim.host.e2e.test.ts',
	},
	{
		method: 'POST',
		paths: ['/api/auth/machine-login/deny'],
		deviceDecisionRefusal: 'deny',
		exposure: ['owner'],
		requestParts: ['form', 'json'],
		documentedAnswers: [200, 400, 401, 403, 409, 415, 429],
		disclosure: 'Only acknowledgment of the caller’s denial.',
		permittedRefusalEffects: ['none'],
		evidence:
			'machine-device-decisions.ts; machine-device-response.ts; machine-decision-claim.host.e2e.test.ts',
	},
	{
		method: 'POST',
		paths: ['/api/auth/oauth2/revoke'],
		exposure: ['cli'],
		requestParts: ['form', 'json'],
		documentedAnswers: [200, 400, 401, 403, 415, 429],
		disclosure: 'An empty revocation acknowledgment or a credential-free refusal.',
		permittedRefusalEffects: ['none'],
		evidence:
			'machine-revocation-hook.ts; machine-device-response.ts; machine-device-login.host.e2e.test.ts',
	},
];
