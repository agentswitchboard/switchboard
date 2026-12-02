import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import './zod-without-jit.js';

const entryPath = join(dirname(fileURLToPath(import.meta.url)), 'entry.tsx');

describe('oauth-approval-ui browser entry CSP compliance', () => {
	it('imports zod-without-jit before any schema module and enables jitless mode', () => {
		const source = readFileSync(entryPath, 'utf8');
		const imports = [...source.matchAll(/^import\s+.*$/gmu)].map((match) => match[0]);
		expect(imports[0]).toBe("import './zod-without-jit.js';");
		const contractsIndex = imports.findIndex((line) => line.includes('../contracts.js'));
		expect(contractsIndex).toBeGreaterThan(0);
		expect(z.config().jitless).toBe(true);
	});
});
