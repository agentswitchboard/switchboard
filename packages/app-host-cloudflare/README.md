# Switchboard application Worker

This stateless Worker serves the signed-in application and its same-origin BFF. Auth retains canonical sessions, memberships, factors, signing keys and authorization fences. The app binds no database or Durable Object.

`APP_CONFIGURATION` is JSON with canonical `appOrigin`, `authOrigin`, registered `clientId`, relative `postLogoutRedirectPath` and exact `centralWebSocketOrigin`. Auth registers the same callback (`/auth/callback`), logout path, audience equal to appOrigin, confidential basic authentication and S256 PKCE. Both app and admin first-party relying parties use the `web:session` scope.

Supply `APP_OAUTH_CLIENT_SECRET` through a protected secret binding. Auth receives the same client secret in its protected `FIRST_PARTY_WEB_CLIENT_SECRETS` JSON map keyed by client ID, plus a separate `AUTH_END_SESSION_SIGNING_KEY`. These are supplied to auth only when first-party clients are configured. Never place resolved credentials in Wrangler vars or Git.

`APP_SESSION_KEYS` is a protected JSON array of one or two `{ "keyId": "...", "key": "..." }` entries. Each key is exactly 32 bytes encoded as canonical unpadded base64url. The first entry seals cookies; all retained entries decrypt them. Rotate by putting the new key first and retaining the old key during the overlap. Removing a key invalidates cookies sealed by it.

The three auth Service Bindings are distinct: `AUTH_HTTP` reaches the default token endpoint, `AUTH_BFF` reaches the private AuthBff entrypoint, and `AUTH_JWKS` reaches SignInJwks. Composer uses `COMPOSER_PROXY` and `COMPOSER_REQUESTS`. Copy `wrangler.example.jsonc` into the deployment-owned configuration and replace its placeholders under RELEASE.md; this package performs no deployment.

Login, callback and step-up keep their five-minute PKCE transaction in a sealed host-only cookie. The seven-day app handle contains only session/person IDs and timestamps and is capped by the canonical auth-session deadline. It confers no cached permission: BFF calls check current auth state, including before compose forwarding. Every mutation requires the exact app Origin, same-origin Fetch Metadata and no Authorization header.

Run from the monorepo root with pinned pnpm and Node 24.7.0: `pnpm build`, `pnpm check`, `pnpm test:unit`, `pnpm test:integration`. Browser and sibling-origin workerd proofs live in sign-in-test-support; local fixture evidence does not establish custom-domain TLS or hosted identity acceptance.

## Startup timing

HTML and web-token responses include Server-Timing for the first non-asset request in an isolate (`cold`), route-context or mint RPC time (`bff`), document rendering and total handler time. The Worker emits one custom summary on cold requests, requests taking at least 250 ms and server errors. Custom spans and summaries use route templates and allowlisted methods. Assets produce neither timing headers nor custom request summaries.

The example enables invocation logs and persisted traces at full sampling. Cloudflare's automatic telemetry can include raw request URLs such as callback query strings. Review access and retention before enabling it on a deployed Worker.
