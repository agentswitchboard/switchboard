// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it } from 'vitest';

import { oauthApprovalPageModelSchema } from '../contracts.js';
import { ApprovalBootstrapView } from './oauth-approval-view.js';

afterEach(cleanup);

it.each([
	['pending', 'warning'],
	['authorizing', 'warning'],
	['completed', 'positive'],
	['failed', 'destructive'],
])('shows the %s application in the %s tone', (status: string, tone: string): void => {
	const model = oauthApprovalPageModelSchema.parse({
		kind: 'application-progress',
		applications: [{ applicationId: 'workspace-app', label: 'Workspace', status }],
	});
	render(
		createElement(ApprovalBootstrapView, {
			bootstrap: { page: 'approval', model, continueUrl: 'https://example.invalid/continue' },
		}),
	);
	const badge = screen.getByText(status);
	expect(badge.dataset.slot).toBe('badge');
	expect(badge.classList).toContain(`bg-${tone}-tint`);
});
