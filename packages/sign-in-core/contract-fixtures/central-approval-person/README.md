# Central person approval reply vectors

Consumer fixture copy from codex-router `4d32bdcf7b89` (`v0.1.227`), `crates/collaboration-central-core/contracts/approval-person-reply-vectors.json` (described by `approval-person-results.md` beside it). Producer source: `crates/approval-request-protocol/` and `crates/central-link-protocol/src/person_link_rpc.rs`. Each entry is the exact JSON text central writes for one `ApprovalListReply`, `ApprovalReadReply` or `ApprovalDecideReply`; this copy uses Switchboard indentation around those strings and does not change them. Do not rewrite the producer cases here.

`person-link-calls.unit.test.ts` decodes every vector with the `listPersonApprovals`, `readPersonApproval` and `decidePersonApproval` answer schemas and requires the parsed value to equal the producer object, field for field.

These vectors define parsing only. A stand-in central that answers with them earns no credit for central's visibility, decision or retained-result rules; those are proven on central's side.
