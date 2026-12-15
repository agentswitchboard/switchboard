import type { AuthBffService } from '@agent-collaboration/sign-in-core/better-auth';
import { z } from 'zod';

import { returnToSchema } from '#app-host-cloudflare/return-to';
import { appSessionKeysSchema } from '#app-host-cloudflare/session-cookie';

const canonicalOrigin = z.string().refine((value) => {
	const origin = URL.parse(value);
	return (
		origin !== null &&
		origin.origin === value &&
		origin.username === '' &&
		origin.password === '' &&
		/^[a-z0-9.-]+$|^\[[0-9a-f:]+\]$/u.test(origin.hostname) &&
		(origin.protocol === 'https:' ||
			(origin.protocol === 'http:' &&
				['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)))
	);
});
const configurationSchema = z
	.strictObject({
		appOrigin: canonicalOrigin,
		authOrigin: canonicalOrigin,
		clientId: z.string().min(1),
		postLogoutRedirectPath: returnToSchema.default('/'),
		centralWebSocketOrigin: z.string().refine((value) => {
			const origin = URL.parse(value);
			return (
				origin !== null &&
				origin.origin === value &&
				origin.username === '' &&
				origin.password === '' &&
				/^[a-z0-9.-]+$|^\[[0-9a-f:]+\]$/u.test(origin.hostname) &&
				(origin.protocol === 'wss:' ||
					(origin.protocol === 'ws:' &&
						['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)))
			);
		}),
	})
	.refine((configuration) => configuration.appOrigin !== configuration.authOrigin);
export type AppConfiguration = z.infer<typeof configurationSchema>;
export interface AppWorkerBindings {
	readonly APP_CONFIGURATION: string;
	readonly APP_SESSION_KEYS: string;
	readonly APP_OAUTH_CLIENT_SECRET: string;
	readonly AUTH_HTTP: { readonly fetch: (request: Request) => Promise<Response> };
	readonly AUTH_JWKS: { readonly fetch: (request: Request) => Promise<Response> };
	readonly AUTH_BFF: AuthBffService;
	readonly COMPOSER_PROXY: { readonly fetch: (request: Request) => Promise<Response> };
	readonly COMPOSER_REQUESTS: {
		readonly limit: (input: { readonly key: string }) => Promise<{ readonly success: boolean }>;
	};
}
export function appWorkerConfiguration(bindings: AppWorkerBindings): {
	readonly configuration: AppConfiguration;
	readonly keys: z.infer<typeof appSessionKeysSchema>;
	readonly clientSecret: string;
} {
	return {
		configuration: configurationSchema.parse(JSON.parse(bindings.APP_CONFIGURATION)),
		keys: appSessionKeysSchema.parse(JSON.parse(bindings.APP_SESSION_KEYS)),
		clientSecret: z.string().min(32).parse(bindings.APP_OAUTH_CLIENT_SECRET),
	};
}
