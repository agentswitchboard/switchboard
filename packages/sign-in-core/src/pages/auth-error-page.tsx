/** @jsxImportSource react */
import {
	Button,
	Card,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from '@agent-collaboration/tool-access-ui/server';
import type * as React from 'react';

import type { PageNonce } from '#sign-in-core/contracts/page-nonce';
import { pageDocument } from '#sign-in-core/pages/page-document';

interface AuthErrorCopy {
	readonly heading: string;
	readonly description: string;
}

/** Provider and Better Auth error codes are short slugs; anything else is not echoed as a code. */
const displayableErrorCodePattern = /^[a-z0-9_-]{1,64}$/i;

function describeAuthError(errorCode: string | null): AuthErrorCopy {
	if (errorCode === null)
		return {
			heading: "Sign-in couldn't be completed",
			description: 'Something went wrong while signing you in. Start again from the sign-in page.',
		};
	switch (errorCode) {
		case 'not-allowed':
		case 'access_denied':
		case 'signup_disabled':
			return {
				heading: "Sign-in wasn't allowed",
				description:
					"This account isn't authorized to sign in to Switchboard. Check that you picked the invited Google or GitHub account, or ask an organization owner for an invitation.",
			};
		case 'account_not_linked':
			return {
				heading: "This login method isn't linked",
				description:
					'Sign in with the provider you originally used for Switchboard before linking another provider to your account.',
			};
		case 'state_mismatch':
		case 'state_not_found':
		case 'invalid_code':
		case 'unable_to_get_user_info':
		case 'unable_to_create_user':
			return {
				heading: 'Sign-in expired or failed',
				description:
					"We couldn't finish verifying that sign-in attempt. Start again from the sign-in page.",
			};
		default:
			return {
				heading: "Sign-in couldn't be completed",
				description:
					'Something went wrong while signing you in. Start again from the sign-in page.',
			};
	}
}

/** The `?error=` value is attacker-chosen; only a slug-shaped code is shown, so the trusted
 * sign-in origin never displays arbitrary text as an "Error code". */
function displayableErrorCode(raw: string | null): string | null {
	if (raw === null) return null;
	const trimmed = raw.trim();
	return displayableErrorCodePattern.test(trimmed) ? trimmed : null;
}

/** Friendly HTML error page for Better Auth's `/api/auth/error` redirect target. */
export function renderAuthErrorPage(props: {
	readonly nonce: PageNonce;
	readonly error: string | null;
}): Response {
	const errorCode = displayableErrorCode(props.error);
	const copy = describeAuthError(errorCode);
	const content: React.ReactElement = (
		<Card>
			<CardHeader>
				<CardTitle>{copy.heading}</CardTitle>
				<CardDescription>{copy.description}</CardDescription>
			</CardHeader>
			{errorCode !== null && (
				<CardContent>
					<p className="text-xs text-muted-foreground">
						Error code: <code className="font-mono break-all">{errorCode}</code>
					</p>
				</CardContent>
			)}
			<CardFooter>
				<Button nativeButton={false} render={<a href="/sign-in" />} className="w-full">
					Back to Sign in
				</Button>
			</CardFooter>
		</Card>
	);
	const document = pageDocument({
		title: 'Sign-in error',
		nonce: props.nonce,
		challenge: 'none',
		scripts: '',
		children: content,
	});
	return new Response(document.html, { status: 200, headers: document.headers });
}

/** Clean page for `/consent` when reached directly; all Switchboard clients skip consent. */
export function renderConsentPage(props: {
	readonly nonce: PageNonce;
	readonly showOrganizationAdmin: boolean;
	readonly showPeopleLink: boolean;
	readonly showMachinesLink: boolean;
	readonly hasActiveOrganization: boolean;
}): Response {
	const content: React.ReactElement = (
		<Card>
			<CardHeader>
				<CardTitle>No extra consent needed</CardTitle>
				<CardDescription>
					Switchboard's built-in clients don't require a separate consent step. Continue to your
					account below.
				</CardDescription>
			</CardHeader>
			<CardFooter className="flex flex-col gap-2">
				{props.hasActiveOrganization ? (
					<>
						{props.showOrganizationAdmin && (
							<Button
								nativeButton={false}
								render={<a href="/organization-admin" />}
								className="w-full"
							>
								Organizations &amp; Workspaces
							</Button>
						)}
						{props.showPeopleLink && (
							<Button
								nativeButton={false}
								variant="outline"
								render={<a href="/people" />}
								className="w-full"
							>
								People
							</Button>
						)}
						{props.showMachinesLink && (
							<Button
								nativeButton={false}
								variant="outline"
								render={<a href="/device" />}
								className="w-full"
							>
								Approve Device
							</Button>
						)}
						<Button
							nativeButton={false}
							variant={props.showOrganizationAdmin ? 'outline' : 'default'}
							render={<a href="/me" />}
							className="w-full"
						>
							Account &amp; Security
						</Button>
					</>
				) : (
					<Button nativeButton={false} render={<a href="/owner-ready" />} className="w-full">
						Continue account setup
					</Button>
				)}
			</CardFooter>
		</Card>
	);
	const document = pageDocument({
		title: 'Authorization consent',
		nonce: props.nonce,
		challenge: 'none',
		scripts: '',
		children: content,
	});
	return new Response(document.html, { status: 200, headers: document.headers });
}
