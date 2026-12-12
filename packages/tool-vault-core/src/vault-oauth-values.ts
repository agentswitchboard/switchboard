import { z } from 'zod';

import { encodeUtf8 } from '#tool-vault-core/vault-byte-encoding';

/** Rust McpScope counts UTF-8 bytes and excludes Unicode whitespace and control characters. */
export const mcpScopeSchema = z
	.string()
	.min(1)
	.refine(
		(value) =>
			value.isWellFormed() &&
			encodeUtf8(value).length <= 256 &&
			!/[\p{White_Space}\p{Cc}]/u.test(value),
	);
