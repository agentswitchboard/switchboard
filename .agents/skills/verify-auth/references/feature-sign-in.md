# Sign-in

**What a person can do:** sign in with a passkey on the website, and sign in on the command line, also on a machine that has no browser.

Before a merge, for a pushed commit:

```sh
pnpm verify:sign-in --commit "$COMMIT" --flows passkey-sign-in,cli-sign-in
pnpm exec tsx scripts/verify-auth/person-cli-device-login.ts --host both
```

On staging and after a deploy, reading only:

```sh
pnpm verify:sign-in:deployed --origin "$ORIGIN"
```

| Check | It passes when |
| --- | --- |
| [passkey](passkey-sign-in.md) | a verified passkey makes a session; a refused one leaves none |
| [command line with a browser](cli-sign-in.md) | the delivered command finishes with a click and with the keyboard |
| [command line without a browser](person-cli-device-login.md) | the typed code is approved after a fresh second factor, and a denied one gives no login |
| [the deployed pages](deployed-smoke.md) | all of its checks pass at that origin |

**It does not show:** the real identity providers, a physical authenticator, or a person's own sign-in on production.
