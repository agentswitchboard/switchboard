import { z } from 'zod';

import { oauthShellNonceSchema } from '../contracts.js';
import { renderOAuthHtmlShell } from '../shell/oauth-html-shell.js';

const waitingForAccessPropsSchema = z
	.object({
		assetBasePath: z.string().startsWith('/').max(512).optional(),
		emailAddress: z.email().optional(),
		javascriptAssetName: z.string().regex(/^oauth\.[a-f0-9]{16}\.js$/u),
		nonce: oauthShellNonceSchema,
		stylesheet: z.string().regex(/^oauth\.[a-f0-9]{16}\.css$/u),
	})
	.strict();

export function renderWaitingForAccessPage(
	input: z.infer<typeof waitingForAccessPropsSchema>,
): string {
	const props = waitingForAccessPropsSchema.parse(input);
	return renderOAuthHtmlShell({
		title: 'Waiting for access',
		assets: {
			assetBasePath: props.assetBasePath ?? '/oauth/assets',
			stylesheetAssetName: props.stylesheet,
			javascriptAssetName: props.javascriptAssetName,
			nonce: props.nonce,
		},
		bootstrap: {
			page: 'waiting-for-access',
			model: props.emailAddress === undefined ? {} : { emailAddress: props.emailAddress },
		},
	});
}
