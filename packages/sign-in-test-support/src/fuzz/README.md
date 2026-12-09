# Sign-in Hegel campaigns

These permanent tests run in the existing unit and host lanes. Request campaigns
run each method/path as each caller. The default HTTP pass coalesces the fieldless
`boundary` case with the byte-identical `near-valid` witness in the same encoding.
`request-budget.unit.test.ts` checks those pairs and covers the full inventory of
valid, per-field and transport variants. Each host case retains its full-inventory
index and runs its own Hegel case. An explicit `SIGN_IN_FUZZ_CASES` uses the full
schedule as its reference: more cases add random draws, fewer emit an
`F1-reduced-run` record. `SIGN_IN_FUZZ_REPLAY` can still select either label.
Organization campaigns use
100 cases, each with 50 state-machine steps, on both storage engines. Hegel's
database is disabled and the default seed is `20261117`.

Run from the workspace root after the normal workspace build:

```sh
pnpm exec vitest run --project unit packages/sign-in-test-support/src/fuzz
SIGN_IN_TEST_HOST=cloudflare pnpm exec vitest run --project e2e-host packages/sign-in-test-support/src/fuzz
SIGN_IN_TEST_HOST=node pnpm exec vitest run --project e2e-host packages/sign-in-test-support/src/fuzz
```

The person-link call bodies are their own family (`person-link-call-bodies.ts`): the paging calls' `limit` at near-valid -1, boundary 0, 1 and 101, and wrong-type null. The unit lane proves sign-in's encoder refuses every out-of-range or mistyped one; `person-link-call-bodies.host.e2e.test.ts` sends each past the encoder on a real link and requires real central (B2e, both pairings) to answer the in-range ones and close the link with 1008 on the rest.

The host lane needs the existing verify-auth prerequisites. `SIGN_IN_FUZZ_SEED`
replays a printed seed. `SIGN_IN_FUZZ_CASES` replaces the S2 count per route and caller (raise it for a deep run, lower it for a diagnostic one);
a reduced run does not satisfy the full campaign. Failures retain the named
property, shrunk draws and safe case notes. Hegel has no shrink limit, so after 15 candidates following a first failure the rest are not run; the report then says the shrink budget was exhausted, that the candidate was not run, and gives the latest failure an executed case produced as an unshrunk finding (`fuzz-settings.ts`). A runner can timestamp
`F1-case-start` and `F1-case-end` records to measure case duration without adding
a wall clock to the assertions.

One request harness serves one caller lane (Node) or one file (workerd) and is shared by its groups. The first case on a shared harness waits for deferred work, wipes storage and controlled Central peer state, verifies every table and the cookie jar are empty, runs full native setup (owner/member social sign-in + TOTP confirmation, organizations, invitations, deferred-work settlement), and captures a harness-bound baseline snapshot (`WeakMap<RequestHarness, NativeRequestBaseline>`) of SQLite `INSERT` statements, exact table row counts, controlled Central peer state (`stamps`, `floors`, reply/setup modes), and an opaque software TOTP snapshot. Later cases on that harness settle deferred work, clear cookies, atomically wipe-and-restore SQLite in FK order, restore Central peer state, verify row counts and an empty cookie jar, hydrate an isolated software TOTP authenticator, and still execute every per-case step live (`set-active`, cryptographic `get-session`, per-route machine/passkey/OAuth2/callback ceremonies, fresh per-case `caseId` browser transport addresses, and full before/after storage snapshots). Authenticated `/api/ui/compose` cases always build a fresh cold native baseline (never reading or overwriting the cache) so each case receives fresh person IDs and an independent 20-request composer quota on the workerd isolate. Any fixture or host clock change (`POST /__auth-proof/set-clock`) invalidates the cached baseline and rebuilds natively; a failed restore quarantines the cache and a failed group discards the harness.

The following fixture state has process lifetime:

- Central provisioning observation arrays (`exchanges`, `arrivals`, `pushes`, `sends`,
  `digestReads`) remain append-only and are sliced per request window; behavior-bearing
  peer state (`stamps`, `floors`, reply/setup modes) is snapshotted and restored with
  each harness baseline and cleared on `resetRequestHarness`. Deferred work finishes
  before every reset or restore. This is local consumer proof, not central CAS or
  isolation proof.
- The external provider's issued-code registry, Turnstile issued-token registry,
  browser/address map and native rate-limit counters remain in memory. Each case
  obtains new one-use codes/tokens and fresh `caseId`-namespaced browser addresses,
  and authenticated `/api/ui/compose` cases obtain fresh person IDs for the isolate's
  user-keyed composer limiter. A rate-limited generated request still has to satisfy
  its row's documented answer and refusal-effect checks.
- Gateway Durable Object storage and the upstream effect ledger are not reset.
  Sign-in request families never call the Gateway; no workspace admission is
  claimed here. The harness declares no KV namespace.
- Transport observation arrays and readiness receipts remain append-only evidence.
  They do not decide the request's expected response or storage state.

Proof covers local Node/workerd, real SQLite/D1, controlled providers, a software
authenticator and an injected clock. It does not establish real provider or
physical-authenticator behavior, hosted Cloudflare, or concurrent interleavings.
Bombadil UI exploration lives in `packages/sign-in-test-support/src/bombadil/`
(`pnpm verify:sign-in:bombadil`). Keep runtime receipts outside Git.
