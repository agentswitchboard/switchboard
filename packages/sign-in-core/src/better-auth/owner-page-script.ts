import type { OwnerAuthorizationProfile } from '#sign-in-core/better-auth/minimal-owner-pages';

/**
 * Turnstile readiness bootstrap for the `/sign-in` shell.
 * Publishes `window.signInTurnstile` (`loading` | `ready` | `failed`) and dispatches
 * `sign-in-turnstile-ready` / `sign-in-turnstile-failed` for the React SPA and passkey queue.
 * React (`SignInRouteView`) is the sole owner of `window.turnstile.render(...)` and
 * `window.turnstile.reset(...)`, eliminating duplicate-render races.
 */
export function ownerPageScript(props: {
	readonly ready: boolean;
	readonly callback: string;
	readonly resume: string | null;
	readonly profile?: OwnerAuthorizationProfile | undefined;
}): string {
	if (props.ready) return '';
	return `<script>
window.signInTurnstile='loading';
window.addEventListener('error',(event)=>{if(event.target?.id!=='sign-in-turnstile-script')return;window.signInTurnstile='failed';window.dispatchEvent(new Event('sign-in-turnstile-failed'));const statusElement=document.getElementById('status');if(statusElement)statusElement.textContent='Sign-in verification is unavailable.';},true);
window.onSignInTurnstileReady=()=>{window.signInTurnstile='ready';window.dispatchEvent(new Event('sign-in-turnstile-ready'));};
</script>`;
}
