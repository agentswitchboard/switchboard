import { jsonFamily } from './request-family';

export const requestFamily = jsonFamily(
	'/api/auth/organization/workspace-member-candidate',
	(context) => ({
		organizationId: context.organizationId,
		email: 'person@example.invalid',
	}),
);
