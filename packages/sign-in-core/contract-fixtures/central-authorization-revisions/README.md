# Central authorization revision producer fixtures

Keep `AuthorizationRevision.fixtures.json`, `AuthorizationRevision.negatives.json` and `AuthorizationRevision.schema.json` in byte-for-byte lockstep with codex-router `PQ2-DEL-07 P1` under `crates/collaboration-central-core/contracts/`. Central owns the examples and schema. The policy digest is the SHA-512 of the canonical policy in 128 lowercase hexadecimal characters. The negative examples include a legacy 64-character digest.

The acknowledgement files retain the original codex-router revision `c74b7792dc70f96d981e73c4018c5c2781bd1524`.

`POST /internal/organization-authorization-revisions`, on the private link only, carries one closed, tagged body: `{kind: "organization", organizationId, revision, state, permissionPolicyDigest}` or `{kind: "person", organizationId, personId, subjectId, revision, state}`. Only HTTP 200 with exactly `{acknowledgedRevision}` (central's retained floor after commit) is an acknowledgement. 403 (wrong organization), 409 (conflict) and 412 (no organization floor yet) are refusals; 503, including an unstamped or untrusted Fleet, means retry. Error bodies are empty.

These fixtures define parsing only; a recording peer that matches them earns no credit for central's floor apply, conflict detection or ACK-after-commit.
