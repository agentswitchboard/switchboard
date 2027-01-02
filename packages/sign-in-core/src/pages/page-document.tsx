import type { PageNonce } from '#sign-in-core/contracts/page-nonce';
import {
	centralPersonLinkUrl,
	isDialablePersonLinkUrl,
	personLinkSubprotocols,
	personLinkTokenPath,
} from '#sign-in-core/contracts/person-link-mint';
import { isSignedInNavigationPath } from '#sign-in-core/contracts/sign-in-navigation';
import {
	signInRouteBundleKey,
	signInAssetVersionHeader,
	signInAssetVersionAttribute,
} from '#sign-in-core/contracts/sign-in-route-bundles';
import {
	signInIslandAttribute,
	type SignInIslandState,
} from '#sign-in-core/pages/islands/sign-in-island-state';
import {
	interFontBase64,
	interFontPath,
	jetbrainsMonoFontBase64,
	jetbrainsMonoFontPath,
	signInAssetsVersion,
	signInPageJsAssets,
	signInPagesIslandPath,
	signInRouteEntryPaths,
	signInRouteModulePreloads,
	signedInPageModulePreloads,
	standaloneOrganizationAdminModulePreloads,
	signInTopologyStylesheet,
	signInTopologyStylesheetPath,
	signInStylesheet,
	signInStylesheetPath,
} from '#sign-in-page-assets';

function decodeBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index);
	}
	return bytes;
}

const interFontBytes = decodeBase64ToBytes(interFontBase64);
const jetbrainsMonoFontBytes = decodeBase64ToBytes(jetbrainsMonoFontBase64);

export const signInFaviconPath = '/assets/favicon-v1.svg';

const signInFaviconSvg = [
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">',
	'<rect width="32" height="32" rx="7" fill="#2563eb"/>',
	'<text x="16" y="23" text-anchor="middle" font-family="system-ui,-apple-system,sans-serif" font-size="21" font-weight="700" fill="#ffffff">S</text>',
	'</svg>',
].join('');

const immutableAssetCacheControl = 'public, max-age=31536000, immutable';
const faviconIcoCacheControl = 'public, max-age=86400';

/**
 * Static page assets served from memory on both hosts: content-hashed CSS, JS, and self-hosted
 * `.woff2` fonts (`immutable`), plus the hand-versioned `/assets/favicon-v1.svg` (bump `v1` when
 * changing its SVG) and `/favicon.ico` (`max-age=86400`).
 */
const pageAssets: ReadonlyMap<
	string,
	{
		readonly body: string | Uint8Array<ArrayBuffer>;
		readonly contentType: string;
		readonly cacheControl?: string;
	}
> = new Map([
	[
		signInTopologyStylesheetPath,
		{ body: signInTopologyStylesheet, contentType: 'text/css; charset=utf-8' },
	],
	[signInStylesheetPath, { body: signInStylesheet, contentType: 'text/css; charset=utf-8' }],
	...signInPageJsAssets.map(
		([path, body]) => [path, { body, contentType: 'text/javascript; charset=utf-8' }] as const,
	),
	[interFontPath, { body: interFontBytes, contentType: 'font/woff2' }],
	[jetbrainsMonoFontPath, { body: jetbrainsMonoFontBytes, contentType: 'font/woff2' }],
	[signInFaviconPath, { body: signInFaviconSvg, contentType: 'image/svg+xml; charset=utf-8' }],
	[
		'/favicon.ico',
		{
			body: signInFaviconSvg,
			contentType: 'image/svg+xml; charset=utf-8',
			cacheControl: faviconIcoCacheControl,
		},
	],
]);

export function pageAssetResponse(
	request: Request,
	extraScripts?: ReadonlyMap<string, string>,
): Response | null {
	const pathname = new URL(request.url).pathname;
	const script = extraScripts?.get(pathname);
	const asset =
		pageAssets.get(pathname) ??
		(script === undefined
			? undefined
			: { body: script, contentType: 'text/javascript; charset=utf-8' });
	if (asset === undefined || !['GET', 'HEAD'].includes(request.method)) return null;
	return new Response(request.method === 'HEAD' ? null : asset.body, {
		headers: {
			'content-type': asset.contentType,
			'cache-control': asset.cacheControl ?? immutableAssetCacheControl,
			'x-content-type-options': 'nosniff',
		},
	});
}

interface PageAssetCache {
	readonly match: (request: Request) => Promise<Response | undefined>;
	readonly put: (request: Request, response: Response) => Promise<unknown>;
}
function isPageAssetCache(cache: unknown): cache is PageAssetCache {
	return (
		typeof cache === 'object' &&
		cache !== null &&
		'match' in cache &&
		typeof cache.match === 'function' &&
		'put' in cache &&
		typeof cache.put === 'function'
	);
}
export async function serveCachedPageAsset(
	request: Request,
	cache: unknown,
	waitUntil: (work: Promise<unknown>) => void,
): Promise<Response | null> {
	const url = new URL(request.url);
	if (!pageAssets.has(url.pathname) || !['GET', 'HEAD'].includes(request.method)) return null;
	if (!isPageAssetCache(cache)) return pageAssetResponse(request);
	// Share only public static page assets. A HEAD miss must never populate an empty GET.
	const key = new Request(url.origin + url.pathname);
	try {
		const hit = await cache.match(key);
		if (hit) return request.method === 'HEAD' ? new Response(null, { headers: hit.headers }) : hit;
		const asset = pageAssetResponse(key);
		if (asset) waitUntil(cache.put(key, asset.clone()).catch(() => undefined));
		return request.method === 'HEAD' ? pageAssetResponse(request) : asset;
	} catch {
		return pageAssetResponse(request);
	}
}

function pageIslandScript(entryPath: string): string {
	return `<script type="module" fetchpriority="high">import { mountSignInIslands } from ${JSON.stringify(entryPath)}; mountSignInIslands(document);</script>`;
}

export const signInPagesIslandScript = pageIslandScript(signInPagesIslandPath);

function routeModulePreloads(state: SignInIslandState, entryPath?: string): readonly string[] {
	if (entryPath !== undefined) return [entryPath];
	switch (state.kind) {
		case 'signed-in-app': {
			if (state.initialRouteContext?.kind === 'contribution')
				return signInRouteModulePreloads['signed-in-app'];
			const page = state.navigation.page;
			if (isSignedInNavigationPath(page) || page === '/organization-admin')
				return signedInPageModulePreloads[page];
			throw new Error('A signed-in document requires a signed-in route');
		}
		case 'organization-admin':
			return standaloneOrganizationAdminModulePreloads;
		case 'device-approval':
			return signInRouteModulePreloads.device;
		case 'auth-error':
		case 'consent-notice':
		case 'device-sign-in':
		case 'factor-enrollment':
		case 'factor-refusal':
		case 'organization-people':
		case 'owner-ready':
		case 'recovery-codes':
		case 'sign-in':
			return signInRouteModulePreloads[signInRouteBundleKey(state)];
		default:
			return state satisfies never;
	}
}

function personLinkPrebootOrganization(state: SignInIslandState): string | undefined {
	if (state.kind === 'organization-admin') return state.organizationId;
	if (
		state.kind === 'signed-in-app' &&
		(state.navigation.page === '/machines' ||
			state.navigation.page === '/approvals' ||
			state.navigation.page === '/organization-admin')
	) {
		return state.navigation.activeOrganization.organizationId;
	}
	return undefined;
}

export function personLinkPrebootScript(
	organizationId: string,
	centralWebSocketOrigin: string,
): string {
	const url = centralPersonLinkUrl({ centralWebSocketOrigin, organizationId, client: 'web' });
	if (!isDialablePersonLinkUrl({ url, organizationId, client: 'web' })) return '';
	const settings = JSON.stringify({
		organizationId,
		url,
		path: personLinkTokenPath({ organizationId, client: 'web' }),
		protocols: personLinkSubprotocols(''),
	}).replaceAll('<', '\\u003c');
	// The deadline owns the socket until the consumer synchronously replaces the
	// buffering listeners. Keep the original response readable for schema validation.
	return `<script>if(globalThis.fetch && !globalThis.document?.hidden){
 const {organizationId,url,path,protocols}=${settings};
 const mark=name=>globalThis.performance?.mark?.('sb:'+name);
 mark('preboot-token-start');
 const tokenResponsePromise=fetch(path,{method:'POST',priority:'high',redirect:'manual',credentials:'same-origin',headers:{'content-type':'application/json'},body:'{}'});
 let socket,timer,aborted=false;
 const events=[];
 const buffer=event=>{if(event.type==='open')mark('ws-open');events.push(event)};
 const release=()=>{
   window.removeEventListener?.('pagehide',abort);
   if(timer!==undefined)clearTimeout(timer);
   if(socket)for(const name of ['message','open','close'])socket.removeEventListener(name,buffer);
   if(window.__switchboardPrebootPersonLink===handoff)delete window.__switchboardPrebootPersonLink;
 };
 const abort=()=>{if(aborted)return;aborted=true;release();socket?.close(1000)};
 const socketAttemptPromise=tokenResponsePromise.finally(()=>mark('preboot-token-end')).then(async response=>{
   if(response.status!==200)return 'invalid-answer';
   const answer=await response.clone().json();
   if(!answer||Object.keys(answer).length!==2||answer.url!==url||typeof answer.token!=='string'||!answer.token)return 'invalid-answer';
   if(aborted||globalThis.document?.hidden)return null;
   try{
     mark('ws-dial-start');
     socket=new WebSocket(url,[protocols[0],protocols[1]+answer.token]);
     for(const name of ['message','open','close'])socket.addEventListener(name,buffer);
     return {socket,take:()=>{release();return aborted?null:events}};
   }catch{return 'dial-failed'}
 }).catch(()=>'invalid-answer');
 const handoff={organizationId,tokenResponsePromise,socketAttemptPromise,abort};
 window.__switchboardPrebootPersonLink=handoff;
 window.addEventListener?.('pagehide',abort,{once:true});
 if(globalThis.setTimeout)timer=setTimeout(abort,15000);
}</script>`;
}

export function escapeHtml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');
}

export type SetupStepStatus = 'done' | 'current' | 'upcoming';

export interface SetupStep {
	readonly title: string;
	readonly status: SetupStepStatus;
	/** Shown under an upcoming step: what has to happen first. */
	readonly note?: string;
}

/** Which third-party challenge a page may load. Only the sign-in page runs
 * Turnstile; signed-in pages name no third party at all (owner, 12 Nov). */
export type PageChallenge = 'turnstile' | 'none';

const turnstileOrigin = 'https://challenges.cloudflare.com';

/**
 * C3: a page whose island dials central names central's one exact person-link origin
 * (`wss://<central host>`, or `ws://` on loopback in tests) in `connect-src`, never a scheme
 * wildcard. Every other page connects only to itself.
 * Self-hosted Inter and JetBrains Mono `.woff2` fonts are served under `font-src 'self'`.
 */
export function pageContentSecurityPolicy(
	nonce: string,
	challenge: PageChallenge,
	centralWebSocketOrigin: string | null = null,
): string {
	const turnstile = challenge === 'turnstile' ? ` ${turnstileOrigin}` : '';
	const central = centralWebSocketOrigin === null ? '' : ` ${centralWebSocketOrigin}`;
	return [
		"default-src 'none'",
		`script-src 'nonce-${nonce}'${turnstile}`,
		"style-src 'self'",
		"font-src 'self'",
		"img-src 'self' data:",
		`connect-src 'self'${turnstile}${central}`,
		// The sign-in page frames only Turnstile. Signed-in pages frame only blob:
		// documents for printing recovery codes. A blob: document inherits this policy.
		`frame-src ${challenge === 'turnstile' ? turnstileOrigin : 'blob:'}`,
		"base-uri 'none'",
		"form-action 'self'",
		"frame-ancestors 'none'",
	].join('; ');
}

/**
 * Zero-SSR static HTML shell (D7, D13).
 * Emits only the minimal static document + HTML-escaped bootstrap JSON for the client React SPA.
 * Never imports any server-side React renderer or UI component library.
 */
export function pageDocument(props: {
	readonly title: string;
	readonly state: SignInIslandState;
	readonly scripts?: string;
	readonly entryPath?: string;
	readonly challenge: PageChallenge;
	readonly headers?: Headers;
	/** Minted by the response builder that decided to render this page (S1). */
	readonly nonce: PageNonce;
	/** Only for a page whose island dials central's person link (C3). */
	readonly centralWebSocketOrigin?: string;
}): { readonly html: string; readonly headers: Headers } {
	const nonce = props.nonce;
	const centralWebSocketOrigin =
		props.state.kind === 'signed-in-app'
			? props.state.centralWebSocketOrigin
			: (props.centralWebSocketOrigin ?? null);
	const headers = new Headers(props.headers);
	headers.set(signInAssetVersionHeader, signInAssetsVersion);
	headers.set('content-type', 'text/html; charset=utf-8');
	headers.set('cache-control', 'no-store');
	headers.set('referrer-policy', 'no-referrer');
	headers.set('x-content-type-options', 'nosniff');
	headers.set(
		'content-security-policy',
		pageContentSecurityPolicy(nonce, props.challenge, centralWebSocketOrigin),
	);
	const shell =
		props.state.kind === 'signed-in-app'
			? `<div data-sb-static-shell="" aria-hidden="true" class="flex min-h-dvh w-full flex-col bg-background text-foreground">
 <div class="phone-top-bar-safe-area bg-rail"><div class="flex h-topbar items-center border-b border-wb-border"><div class="hidden w-rail-compact sm:flex"></div><span class="truncate px-4 text-sm font-semibold text-foreground">${escapeHtml(props.title)}</span></div></div>
 <div class="flex min-w-0 flex-1"><div class="hidden w-rail-compact shrink-0 border-r border-wb-border bg-rail sm:flex"></div><div class="flex-1 space-y-3 p-4"><div class="h-5 w-1/3 rounded-md bg-muted/40"></div><div class="h-12 rounded-md bg-muted/40"></div><div class="h-12 rounded-md bg-muted/40"></div></div></div></div>`
			: '';
	const serializedState = escapeHtml(JSON.stringify(props.state));
	const entryPath = props.entryPath ?? signInRouteEntryPaths[signInRouteBundleKey(props.state)];
	const organizationId = personLinkPrebootOrganization(props.state);
	let preconnect = '';
	let preboot = '';
	if (centralWebSocketOrigin !== null && organizationId !== undefined) {
		const httpOrigin = centralWebSocketOrigin.replace(/^ws/u, 'http');
		preconnect = `<link rel="preconnect" href="${escapeHtml(httpOrigin)}" crossorigin />`;
		preboot = personLinkPrebootScript(organizationId, centralWebSocketOrigin);
	}
	const withNonce = (scripts: string): string =>
		scripts.replaceAll('<script', `<script nonce="${nonce}"`);
	const html = [
		'<!doctype html>',
		'<html lang="en" class="dark">',
		'<head>',
		'<meta charset="utf-8" />',
		'<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />',
		`<title>${escapeHtml(props.title)}</title>`,
		`<link rel="icon" type="image/svg+xml" href="${escapeHtml(signInFaviconPath)}" />`,
		// Start the token request before a blocking stylesheet can hold up the dial.
		withNonce(preboot),
		`<link rel="preload" as="font" type="font/woff2" href="${escapeHtml(interFontPath)}" crossorigin />`,
		`<link rel="stylesheet" fetchpriority="high" href="${escapeHtml(signInStylesheetPath)}" />`,
		...routeModulePreloads(props.state, props.entryPath).map(
			(path) =>
				`<link rel="modulepreload" nonce="${nonce}"${path === entryPath || path.includes('-island-') ? ' fetchpriority="high"' : ''} href="${escapeHtml(path)}" />`,
		),
		props.state.kind === 'signed-in-app' ||
		props.state.kind === 'organization-admin' ||
		props.state.kind === 'device-approval'
			? `<link rel="preload" as="font" type="font/woff2" href="${escapeHtml(jetbrainsMonoFontPath)}" crossorigin />`
			: '',
		preconnect,
		'</head>',
		'<body class="bg-background text-foreground antialiased">',
		`<div id="switchboard-root" ${signInAssetVersionAttribute}="${escapeHtml(signInAssetsVersion)}" ${signInIslandAttribute}="" data-island-state="${serializedState}">${shell}</div>`,
		'<noscript>Enable JavaScript to use Switchboard.</noscript>',
		withNonce(pageIslandScript(entryPath) + (props.scripts ?? '')),
		'</body>',
		'</html>',
	].join('');
	return { html, headers };
}
