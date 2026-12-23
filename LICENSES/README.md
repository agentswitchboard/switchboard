# Switchboard licenses

Switchboard is licensed per package. Each package manifest names its license, and this index maps the packages to the license texts.

## FSL-1.1-ALv2

The repository root ([LICENSE](../LICENSE)) and the 21 private server, user interface, command-line and internal packages under `packages/` are licensed under the Functional Source License, Version 1.1, ALv2 Future License: [FSL-1.1-ALv2.txt](FSL-1.1-ALv2.txt).

Copyright 2025-2026 Shravan Sunder, doing business as AskLuna

## Apache-2.0

The public SDK and contract packages are licensed under the Apache License, Version 2.0: [Apache-2.0.txt](Apache-2.0.txt). Each one ships its own `LICENSE` file.

| Package                                       | Location                                                               |
| --------------------------------------------- | ---------------------------------------------------------------------- |
| `@agent-collaboration/agent-portal-sdk`       | [packages/agent-portal-sdk](../packages/agent-portal-sdk/)             |
| `@agent-collaboration/config-contracts`       | [packages/config-contracts](../packages/config-contracts/)             |
| `@agent-collaboration/oauth-broker-contracts` | [packages/oauth-broker-contracts](../packages/oauth-broker-contracts/) |
| `@agent-collaboration/tool-access`            | [packages/tool-access](../packages/tool-access/)                       |
| `agent-vm-agent-portal-sdk` (Python)          | [python/agent-vm-agent-portal-sdk](../python/agent-vm-agent-portal-sdk/) |

These packages never depend on an FSL-1.1-ALv2 package. The repository checks enforce that for their source, manifests and packed npm artifacts.

## Third-party material

Copied third-party material keeps its own license, listed in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). The self-hosted fonts use the SIL Open Font License 1.1: [OFL-1.1.txt](OFL-1.1.txt).

## Earlier releases

Releases already published under AGPL-3.0-only or MIT remain available under those license grants.
