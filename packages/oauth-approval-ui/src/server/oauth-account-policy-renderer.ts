import {
	oauthAccountPolicyPageSchema,
	oauthOwnerIndexModelSchema,
	type OAuthAccountPolicyPage,
	type OAuthOwnerIndexModel,
} from '../contracts.js';
import { renderOAuthHtmlShell } from '../shell/oauth-html-shell.js';

export { oauthAccountPolicyPageSchema, type OAuthAccountPolicyPage };

export function renderOAuthAccountPolicyPage(props: {
	readonly assetBasePath?: string;
	readonly javascriptAssetName: string;
	readonly model: OAuthAccountPolicyPage;
	readonly nonce: string;
	readonly stylesheet: string;
}): string {
	const model = oauthAccountPolicyPageSchema.parse(props.model);
	const isPreview = model.after !== undefined;
	return renderOAuthHtmlShell({
		title: isPreview ? 'Confirm account policy' : 'Account policy',
		assets: {
			assetBasePath: props.assetBasePath ?? '/oauth/assets',
			stylesheetAssetName: props.stylesheet,
			javascriptAssetName: props.javascriptAssetName,
			nonce: props.nonce,
		},
		bootstrap: {
			page: 'account-policy',
			model,
		},
	});
}

export function renderOAuthOwnerIndex(props: {
	readonly assetBasePath?: string;
	readonly javascriptAssetName: string;
	readonly model: OAuthOwnerIndexModel;
	readonly nonce: string;
	readonly stylesheet: string;
}): string {
	const model = oauthOwnerIndexModelSchema.parse(props.model);
	return renderOAuthHtmlShell({
		title: 'Your agents and accounts',
		assets: {
			assetBasePath: props.assetBasePath ?? '/oauth/assets',
			stylesheetAssetName: props.stylesheet,
			javascriptAssetName: props.javascriptAssetName,
			nonce: props.nonce,
		},
		bootstrap: {
			page: 'owner-index',
			model,
		},
	});
}
