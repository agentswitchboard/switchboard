# Workaround: ML-DSA-65 DPoP typing in Better Auth 1.7.11

## Defect

The 2026-12-21 Phase 1 audit checked installed 1.7.11 and upstream v1.7.31 and
1.8.0-beta.13. Both the default DPOP_SIGNING_ALGORITHMS and the provider's
JWSAlgorithms type omit ML-DSA-65. The provider passes signingAlgorithms to
verifyDpopProof inside resolveDpopTokenBinding for both grants. It exposes no
verifier callback, so B2 would require a fork of @better-auth/oauth-provider.

Owner ruling pq-cryptography/D1 (2026-12-08) authorizes B3 as an explicit
exception to AGENTS.md for the single assertion in ml-dsa-65-dpop-algorithms.ts.
Only that file has the corresponding Oxlint override.

## Evidence

Phase 1 exercised the real provider on Node v26.13.1 and workerd@1.20261216.1.
AS metadata advertised only ML-DSA-65. Both authorization_code and refresh_token
returned 200 with DPoP tokens, refresh rotated the credential, and ES256 returned
400 invalid_dpop_proof on each grant. The separate AKP envelope checks remain
necessary because the installed private-field check misses priv and workerd
accepts noncanonical public-key encodings.

## Removal check

Replace the helper body with one line and run pnpm typecheck.

    return ['ML-DSA-65'];

Once that passes, inline the literal in the provider configuration, remove this
helper, its single-file override and this note, and rerun discovery, exchange,
refresh and mint on both hosts. Keep the strict envelope checks.
