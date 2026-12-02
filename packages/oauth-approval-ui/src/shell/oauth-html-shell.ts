import {
	oauthClientBootstrapSchema,
	oauthShellAssetPropsSchema,
	type OAuthClientBootstrap,
	type OAuthShellAssetProps,
} from '../contracts.js';

export function escapeHtml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');
}

export const oauthBootstrapAttribute = 'data-oauth-bootstrap';

/**
 * Zero-SSR static HTML shell for all Switchboard OAuth approval surfaces (D7, R3).
 * Never imports Hono JSX, `react-dom/server`, or `node:fs`.
 */
export function renderOAuthHtmlShell(props: {
	readonly title: string;
	readonly assets: OAuthShellAssetProps;
	readonly bootstrap: OAuthClientBootstrap;
}): string {
	const assets = oauthShellAssetPropsSchema.parse(props.assets);
	const bootstrap = oauthClientBootstrapSchema.parse(props.bootstrap);
	const assetBasePath = assets.assetBasePath.replace(/\/$/u, '');
	const stylesheetHref = `${assetBasePath}/${assets.stylesheetAssetName}`;
	const scriptSrc = `${assetBasePath}/${assets.javascriptAssetName}`;
	const serializedBootstrap = escapeHtml(JSON.stringify(bootstrap));

	return [
		'<!doctype html>',
		'<html lang="en" class="dark">',
		'<head>',
		'<meta charset="utf-8" />',
		'<meta name="viewport" content="width=device-width, initial-scale=1" />',
		`<title>${escapeHtml(props.title)}</title>`,
		`<link rel="stylesheet" href="${escapeHtml(stylesheetHref)}" />`,
		'</head>',
		'<body class="bg-background text-foreground antialiased">',
		`<div id="oauth-root" ${oauthBootstrapAttribute}="${serializedBootstrap}"></div>`,
		'<noscript>Enable JavaScript to manage Switchboard OAuth permissions.</noscript>',
		`<script nonce="${escapeHtml(assets.nonce)}" type="module" src="${escapeHtml(scriptSrc)}"></script>`,
		'</body>',
		'</html>',
	].join('');
}
