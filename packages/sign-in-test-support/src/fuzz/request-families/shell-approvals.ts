import { queryFamily, type GeneratedRequest, type RequestFamily } from './request-family';

export const requestFamily = queryFamily('/approvals', () => ({}));

/** D118's focused approval page: the classified template, one placeholder for its variable segment. */
export const approvalsDeeplinkPath = '/approvals/{request_id}';

/**
 * A canonical (lowercase) UUIDv7 no approval carries, so the page answers its neutral unknown
 * state. The route admits only a canonical UUIDv7 segment; the bare placeholder is not found.
 */
const sampleApprovalRequestId = '019a3dce-2000-7000-8000-0000000000a1';

/**
 * A classified path as the route admits it: the deeplink template's `{request_id}` becomes the
 * sample request ID; every other path is returned unchanged.
 */
export function withSampleApprovalRequestId(path: string): string {
	return path.replace('{request_id}', sampleApprovalRequestId);
}

const deeplinkTemplateFamily = queryFamily(approvalsDeeplinkPath, () => ({}));

/** The deeplink page, classified by its template and requested at one admitted request ID. */
export const deeplinkRequestFamily: RequestFamily = {
	...deeplinkTemplateFamily,
	generate(testCase, context, step): GeneratedRequest {
		const request = deeplinkTemplateFamily.generate(testCase, context, step);
		return { ...request, pathname: withSampleApprovalRequestId(request.pathname) };
	},
};
