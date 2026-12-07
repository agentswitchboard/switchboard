/** @jsxImportSource react */
import {
	SignInCardView,
	type SignInErrorState,
} from '@agent-collaboration/switchboard-auth-ui/ceremony';
import * as React from 'react';
import { z } from 'zod';

import type { SignInIslandState } from '#sign-in-core/pages/islands/sign-in-island-state';

type SignInState = Extract<SignInIslandState, { readonly kind: 'sign-in' }>;

interface TurnstileSocialRenderOptions {
	readonly sitekey: string;
	readonly action: string;
	readonly size: 'flexible';
	readonly theme: 'dark';
	readonly callback: (token: string) => void;
	readonly 'expired-callback': () => void;
	readonly 'error-callback': () => void;
}

interface SocialTurnstileApi {
	render(container: HTMLElement, options: TurnstileSocialRenderOptions): string;
	reset(widgetId: string): void;
}

const socialSignInResponseSchema = z.object({
	url: z.string().min(1),
});

function readSocialTurnstile(): SocialTurnstileApi | null {
	const candidate: unknown = Reflect.get(window, 'turnstile');
	if (typeof candidate !== 'object' || candidate === null) return null;
	const renderFn: unknown = Reflect.get(candidate, 'render');
	const resetFn: unknown = Reflect.get(candidate, 'reset');
	if (typeof renderFn !== 'function' || typeof resetFn !== 'function') {
		return null;
	}
	return {
		render: (container, options): string => {
			const id: unknown = Reflect.apply(renderFn, candidate, [container, options]);
			return typeof id === 'string' ? id : '';
		},
		reset: (widgetId): void => {
			Reflect.apply(resetFn, candidate, [widgetId]);
		},
	};
}

export function SignInRouteView(props: {
	readonly state: SignInState;
	readonly onPasskeySignIn: (continueLocation: string) => Promise<SignInErrorState | null>;
}): React.ReactElement {
	const { state } = props;
	const widgetSiteKey = state.turnstile.kind === 'widget' ? state.turnstile.siteKey : null;
	const [passkeyPending, setPasskeyPending] = React.useState(false);
	const [socialPending, setSocialPending] = React.useState(false);
	const [error, setError] = React.useState<SignInErrorState | null>(null);
	const captchaRef = React.useRef<HTMLDivElement | null>(null);
	const widgetIdRef = React.useRef<string | null>(null);
	const captchaTokenRef = React.useRef<string | null>(null);

	React.useEffect(() => {
		if (widgetSiteKey === null) return;
		const siteKey = widgetSiteKey;
		function mountTurnstile(): void {
			const container = captchaRef.current;
			if (
				container === null ||
				widgetIdRef.current !== null ||
				container.dataset['rendered'] === '1'
			) {
				return;
			}
			const turnstile = readSocialTurnstile();
			if (turnstile === null) return;
			container.dataset['rendered'] = '1';
			widgetIdRef.current = turnstile.render(container, {
				sitekey: siteKey,
				action: 'sign_in_social',
				size: 'flexible',
				theme: 'dark',
				callback: (token: string): void => {
					captchaTokenRef.current = token.length > 0 ? token : null;
				},
				'expired-callback': (): void => {
					captchaTokenRef.current = null;
				},
				'error-callback': (): void => {
					captchaTokenRef.current = null;
					setError({
						title: 'Sign-in verification is unavailable.',
						detail: 'Reload the page and try again.',
					});
				},
			});
		}

		function handleFailed(): void {
			captchaTokenRef.current = null;
			setError({
				title: 'Sign-in verification is unavailable.',
				detail: 'Reload the page and try again.',
			});
		}

		function handleExternalToken(event: Event): void {
			if (event instanceof CustomEvent && typeof event.detail === 'string') {
				captchaTokenRef.current = event.detail.length > 0 ? event.detail : null;
			}
		}

		function handleExternalExpired(): void {
			captchaTokenRef.current = null;
		}

		if (window.signInTurnstile === 'ready') {
			mountTurnstile();
		} else if (window.signInTurnstile === 'failed') {
			handleFailed();
		}
		window.addEventListener('sign-in-turnstile-ready', mountTurnstile);
		window.addEventListener('sign-in-turnstile-failed', handleFailed);
		window.addEventListener('sign-in-turnstile-token', handleExternalToken);
		window.addEventListener('sign-in-turnstile-expired', handleExternalExpired);
		window.addEventListener('sign-in-turnstile-error', handleFailed);
		return (): void => {
			window.removeEventListener('sign-in-turnstile-ready', mountTurnstile);
			window.removeEventListener('sign-in-turnstile-failed', handleFailed);
			window.removeEventListener('sign-in-turnstile-token', handleExternalToken);
			window.removeEventListener('sign-in-turnstile-expired', handleExternalExpired);
			window.removeEventListener('sign-in-turnstile-error', handleFailed);
		};
	}, [widgetSiteKey]);

	async function handlePasskey(): Promise<void> {
		if (passkeyPending || socialPending) return;
		setPasskeyPending(true);
		setError(null);
		try {
			const nextError = await props.onPasskeySignIn(state.continueLocation);
			if (nextError !== null) {
				setError(nextError);
			}
		} finally {
			setPasskeyPending(false);
		}
	}

	async function handleSocial(provider: 'github' | 'google'): Promise<void> {
		if (passkeyPending || socialPending) return;
		const token = widgetSiteKey === null ? null : captchaTokenRef.current;
		if (widgetSiteKey !== null && token === null) {
			setError({
				title: 'Complete sign-in verification first.',
				detail: 'Wait for the Cloudflare check below to finish, then try again.',
			});
			return;
		}
		setSocialPending(true);
		setError(null);
		captchaTokenRef.current = null;
		try {
			const response = await fetch('/api/auth/sign-in/social', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					...(token === null ? {} : { 'x-captcha-response': token }),
				},
				body: JSON.stringify({ provider, callbackURL: state.callback }),
			});
			const body: unknown = await response.json().catch((): null => null);
			if (!response.ok) {
				setError({
					title: 'Sign-in was refused.',
					detail: 'Complete the verification, then try again.',
				});
				return;
			}
			const parsed = socialSignInResponseSchema.safeParse(body);
			if (!parsed.success) {
				setError({
					title: 'Provider sign-in unavailable',
					detail: 'Please try again.',
				});
				return;
			}
			location.assign(parsed.data.url);
		} catch {
			setError({
				title: 'Owner sign-in unavailable',
				detail: 'Please try again.',
			});
		} finally {
			setSocialPending(false);
			if (widgetIdRef.current !== null) {
				readSocialTurnstile()?.reset(widgetIdRef.current);
			}
		}
	}

	return (
		<SignInCardView
			passkeyPending={passkeyPending || socialPending}
			error={error}
			onPasskeySignIn={(): void => {
				void handlePasskey();
			}}
			onGitHubSignIn={(): void => {
				void handleSocial('github');
			}}
			onGoogleSignIn={(): void => {
				void handleSocial('google');
			}}
			turnstileSlot={
				widgetSiteKey === null && state.resumeProfile !== 'fleet' ? undefined : (
					<div className="flex flex-col gap-2">
						{state.resumeProfile === 'fleet' ? (
							<p className="text-xs text-muted-foreground" data-fleet-cli-continuation="">
								You’re signing in to the codex-router CLI. It can use your Fleet permissions for the
								selected organization, including managing workspaces and answering approvals as the
								owner.
							</p>
						) : null}
						{widgetSiteKey === null ? null : (
							<>
								<div
									ref={captchaRef}
									id="sign-in-captcha"
									className="w-full"
									data-sitekey={widgetSiteKey}
									data-action="sign_in_social"
								/>
								<div
									id="sign-in-passkey-captcha"
									className="w-full"
									data-sitekey={widgetSiteKey}
									data-action="passkey_sign_in"
								/>
							</>
						)}
					</div>
				)
			}
		/>
	);
}
