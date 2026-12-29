# Recorded agent permission asks

The two `session/request_permission` asks of an Antigravity agent (`agy acp` 1.6.4, recorded 26 December 2026): one shell command and one file edit, both declined. Recorded in a sanitized local environment with placeholder paths and IDs: the temporary working directory is `/workspace`, and the session and call IDs are placeholders. Nothing else is changed.

A Mac turns each ask into a `ToolRequestOffer` before Central sees it (codex-router `f59a02fa5031`, `crates/acp-client-runtime/src/approval_bridge/translate_permission.rs`). `tool-request-approvals.unit.test.ts` repeats that translation for the fields these two asks have. It proves what the page shows for real agent input, not the translation itself, which is proven on the Mac's side.
