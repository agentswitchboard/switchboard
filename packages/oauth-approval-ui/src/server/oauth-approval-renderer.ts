import { z } from 'zod';

import {
	oauthInterFontAssetName,
	oauthInterFontBase64,
	oauthJavascript,
	oauthJavascriptAssetName,
	oauthJetbrainsMonoFontAssetName,
	oauthJetbrainsMonoFontBase64,
	oauthStylesheet,
	oauthStylesheetAssetName,
} from '#oauth-approval-assets';

import {
	oauthApprovalAssetManifestSchema,
	oauthApprovalPageModelSchema,
	oauthShellNonceSchema,
	type OAuthApprovalAssetManifest,
	type OAuthApprovalPageModel,
} from '../contracts.js';
import { renderOAuthHtmlShell } from '../shell/oauth-html-shell.js';

const encoder = new TextEncoder();

function decodeBase64ToBytes(base64: string): Uint8Array {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index);
	}
	return bytes;
}

const embeddedManifest: OAuthApprovalAssetManifest = oauthApprovalAssetManifestSchema.parse({
	css: oauthStylesheetAssetName,
	javascript: oauthJavascriptAssetName,
});

export const oauthApprovalFontAssetNames: readonly string[] = [
	oauthInterFontAssetName,
	oauthJetbrainsMonoFontAssetName,
];

const embeddedFiles: Readonly<Record<string, Uint8Array>> = {
	[embeddedManifest.css]: encoder.encode(oauthStylesheet),
	[embeddedManifest.javascript]: encoder.encode(oauthJavascript),
	[oauthInterFontAssetName]: decodeBase64ToBytes(oauthInterFontBase64),
	[oauthJetbrainsMonoFontAssetName]: decodeBase64ToBytes(oauthJetbrainsMonoFontBase64),
};

const renderPropsSchema = z
	.object({
		assetBasePath: z.string().startsWith('/').max(512),
		cancelAction: z.string().startsWith('/').max(1_024).optional(),
		continueUrl: z
			.url()
			.refine((value) => new URL(value).protocol === 'https:', {
				message: 'OAuth continuation URLs must use HTTPS.',
			})
			.optional(),
		csrfToken: z.string().min(32).max(512).optional(),
		formAction: z.string().startsWith('/').max(1_024).optional(),
		javascriptAssetName: z.string().regex(/^oauth\.[a-f0-9]{16}\.js$/u),
		nonce: oauthShellNonceSchema,
		stylesheetAssetName: z.string().regex(/^oauth\.[a-f0-9]{16}\.css$/u),
	})
	.strict();

export interface OAuthApprovalRenderProps {
	readonly assetBasePath: string;
	readonly cancelAction?: string | undefined;
	readonly continueUrl?: string | undefined;
	readonly csrfToken?: string | undefined;
	readonly formAction?: string | undefined;
	readonly javascriptAssetName: string;
	readonly model: OAuthApprovalPageModel;
	readonly nonce: string;
	readonly stylesheetAssetName: string;
}

export interface OAuthApprovalAssetBundle {
	readonly files: Readonly<Record<string, Uint8Array>>;
	readonly fontAssetNames: readonly string[];
	readonly manifest: OAuthApprovalAssetManifest;
}

/** Returns the compiled OAuth CSS, JS, and self-hosted .woff2 fonts from memory (zero runtime fs). */
export function loadOAuthApprovalAssetBundle(): Promise<OAuthApprovalAssetBundle> {
	return Promise.resolve({
		files: embeddedFiles,
		fontAssetNames: oauthApprovalFontAssetNames,
		manifest: embeddedManifest,
	});
}

function pageTitle(model: OAuthApprovalPageModel): string {
	switch (model.kind) {
		case 'permission-selection':
			return 'Choose Google access';
		case 'account-confirmation':
			return 'Confirm Google account';
		case 'disconnect-confirmation':
			return 'Disconnect account authorization';
		case 'disconnected':
			return 'Account authorization disconnected';
		case 'pending':
			return 'Change saved; access is paused';
		case 'application-progress':
			return 'Connecting Google applications';
		case 'partial-completion':
			return 'Some applications need attention';
		case 'completed':
			return 'Google account connected';
		case 'expired':
			return 'Authorization expired';
		case 'cancelled':
			return 'Authorization cancelled';
		case 'failed':
			return 'Authorization failed';
		default:
			return model satisfies never;
	}
}

export function renderOAuthApprovalPage(unparsedProps: OAuthApprovalRenderProps): string {
	const model = oauthApprovalPageModelSchema.parse(unparsedProps.model);
	const renderProps = renderPropsSchema.parse({
		assetBasePath: unparsedProps.assetBasePath,
		...(unparsedProps.cancelAction === undefined
			? {}
			: { cancelAction: unparsedProps.cancelAction }),
		...(unparsedProps.continueUrl === undefined ? {} : { continueUrl: unparsedProps.continueUrl }),
		...(unparsedProps.csrfToken === undefined ? {} : { csrfToken: unparsedProps.csrfToken }),
		...(unparsedProps.formAction === undefined ? {} : { formAction: unparsedProps.formAction }),
		javascriptAssetName: unparsedProps.javascriptAssetName,
		nonce: unparsedProps.nonce,
		stylesheetAssetName: unparsedProps.stylesheetAssetName,
	});

	if (
		(model.kind === 'disconnect-confirmation' ||
			model.kind === 'permission-selection' ||
			model.kind === 'account-confirmation' ||
			model.kind === 'partial-completion') &&
		(renderProps.csrfToken === undefined || renderProps.formAction === undefined)
	) {
		throw new Error(`${model.kind} requires a CSRF token and form action.`);
	}
	if (model.kind === 'application-progress' && renderProps.continueUrl === undefined) {
		throw new Error('application-progress requires a continuation URL.');
	}

	return renderOAuthHtmlShell({
		title: pageTitle(model),
		assets: {
			assetBasePath: renderProps.assetBasePath,
			stylesheetAssetName: renderProps.stylesheetAssetName,
			javascriptAssetName: renderProps.javascriptAssetName,
			nonce: renderProps.nonce,
		},
		bootstrap: {
			page: 'approval',
			model,
			...(renderProps.cancelAction === undefined ? {} : { cancelAction: renderProps.cancelAction }),
			...(renderProps.continueUrl === undefined ? {} : { continueUrl: renderProps.continueUrl }),
			...(renderProps.csrfToken === undefined ? {} : { csrfToken: renderProps.csrfToken }),
			...(renderProps.formAction === undefined ? {} : { formAction: renderProps.formAction }),
		},
	});
}
