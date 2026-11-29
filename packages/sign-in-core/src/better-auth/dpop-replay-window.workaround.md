# Workaround: DPoP replay window in Better Auth 1.7.11

`replayStoreCoveringLastAcceptedSecond` in `person-link-mint-edge.ts` works around an upstream defect. This note is its record.

## Defect

In `@better-auth/core` 1.7.11, `dist/oauth2/dpop.mjs` accepts a proof for longer than it keeps the proof's replay marker:

- **`:171`** refuses a proof only when `nowSeconds - iat > proofMaxAgeSeconds`. So `nowSeconds - iat === maxAge` is still accepted: the whole second `iat + maxAge`.
- **`:185`** reserves the replay marker with `expiresAt = (iat + maxAge) * 1000` ms. That is the start of the same second.

The cleanup is `better-auth` 1.7.11 `dist/db/internal-adapter.mjs:767-771` (`findVerificationValue`). It deletes `verification` rows with `expiresAt < now`, by millisecond.

So within that last accepted second, a used proof's marker can already be gone, and the same proof can be reserved again.

The wrapper keeps every marker until `expiresAt + 1000` ms, past the last accepted instant.

## Evidence

`packages/sign-in-test-support/src/person-link.host.e2e.test.ts:357`, "refuses a used CLI mint proof replayed in its last accepted second, after the store cleans expired markers". It runs on both hosts.

With the wrapper the replayed proof is refused 401 `proof-refused`. Without it, the replay's marker is already gone, so the proof is reserved again and the mint goes on to sign a second token. (That was observed when the proof guarded the person-link upgrade, before sign-in stopped serving the socket; the mint runs the same check, and the test above is what to run to see it again.)

## How to recreate it

Use the controlled clock throughout; there is no wall clock.

1. Sign in the fleet CLI, which gives a person-fleet token and its key.
2. Sign one DPoP proof for the CLI person-link mint:
   - `htm` POST;
   - `htu` the mint URL, `/api/fleet/organizations/{organization}/ws/cli-token` under the issuer;
   - `ath` the token's hash;
   - `iat` 10 s before now, so its last accepted second is still inside the token's 300 s lifetime.
3. Send the mint with the token and the proof. It is answered 200 with a token.
4. Set the clock to `(iat + 300) * 1000 + 300` ms, a few hundred milliseconds into the last accepted second. The default maximum age is 300 s.
5. Run the store's cleanup predicate: delete `verification` rows whose `expiresAt` is before now.
6. Send the same proof with the same, still valid, token.
   - Expected: 401 `proof-refused`, and nothing is signed.
   - Without the wrapper: it is accepted again.

## Removal check

Remove the wrapper when a Better Auth release sets the marker expiry at or after the end of the last accepted second (`expiresAt >= (iat + maxAge + 1) * 1000` ms), or stops accepting that second. Then:

1. Delete `replayStoreCoveringLastAcceptedSecond` and pass `createDpopReplayStore(context.internalAdapter)` directly.
2. Confirm the test above still passes on both hosts with the library store alone.

## The path this cannot fix

The provider's own DPoP checks build the library store directly: `@better-auth/oauth-provider` 1.7.11 `dist/introspect-*.mjs:1216` (`userInfoEndpoint`) and `:1659` (`resolveDpopTokenBinding`, the token endpoint's binding).
