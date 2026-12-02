// First: no schema may be constructed before zod's JIT is switched off.
import './zod-without-jit.js';
import { ToastRegion } from '@agent-collaboration/switchboard-ui';
import { createRoot } from 'react-dom/client';

import { oauthClientBootstrapSchema } from '../contracts.js';
import { oauthBootstrapAttribute } from '../shell/oauth-html-shell.js';
import { OAuthConsentApp } from './oauth-consent-app.js';

export function mountOAuthConsentApp(doc: Document = document): boolean {
	const rootElement = doc.querySelector<HTMLElement>(`[${oauthBootstrapAttribute}]`);
	if (rootElement === null) return false;
	const raw = rootElement.getAttribute(oauthBootstrapAttribute);
	if (raw === null) return false;
	const parsed = oauthClientBootstrapSchema.safeParse(JSON.parse(raw));
	if (!parsed.success) return false;
	createRoot(rootElement).render(
		<>
			<OAuthConsentApp bootstrap={parsed.data} />
			<ToastRegion />
		</>,
	);
	return true;
}

if (typeof document !== 'undefined' && document.getElementById('oauth-root') !== null) {
	mountOAuthConsentApp(document);
}
