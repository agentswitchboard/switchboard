import { describe, expect, it } from 'vitest';

import {
	PORTAL_CATALOG_MAXIMUM_READ_BYTES,
	PortalCatalogReadRequestSchema,
	PortalCatalogReadResultSchema,
	PortalCatalogSourceManifestSchema,
} from './catalog-source-contracts.js';

describe('catalog source contracts', () => {
	it('accepts the maximum stateless read and rejects larger ranges', () => {
		const request = {
			definitionFingerprint: 'a'.repeat(128),
			length: PORTAL_CATALOG_MAXIMUM_READ_BYTES,
			offerId: 'offer-1',
			offset: 0,
		};
		expect(PortalCatalogReadRequestSchema.safeParse(request).success).toBe(true);
		expect(
			PortalCatalogReadRequestSchema.safeParse({
				...request,
				length: PORTAL_CATALOG_MAXIMUM_READ_BYTES + 1,
			}).success,
		).toBe(false);
	});

	it('requires full SHA-512 digests and refuses legacy manifest and file fields', () => {
		const file = { byteLength: 1, namespace: 'n', path: 'module.ts', sha512: 'c'.repeat(128) };
		const manifest = {
			bundleByteLength: 1,
			bundleSha512: 'sha512:' + 'b'.repeat(128),
			definitionFingerprint: 'a'.repeat(128),
			files: [file],
			generatorVersion: '2',
			namespaces: [],
			sdkContractVersion: '1',
		};
		expect(PortalCatalogSourceManifestSchema.parse(manifest)).toEqual(manifest);
		for (const change of [
			{ definitionFingerprint: 'a'.repeat(64) },
			{ bundleSha512: 'sha256:' + 'b'.repeat(64) },
			{ bundleSha512: 'sha512:' + 'b'.repeat(64) },
			{ bundleSha256: 'sha256:' + 'b'.repeat(64) },
			{ files: [{ ...file, sha512: 'c'.repeat(64) }] },
			{ files: [{ ...file, sha256: 'c'.repeat(64) }] },
		]) {
			expect(PortalCatalogSourceManifestSchema.safeParse({ ...manifest, ...change }).success).toBe(
				false,
			);
		}
	});

	it('rejects malformed base64 and traversal paths at the portable contract boundary', () => {
		expect(
			PortalCatalogReadResultSchema.safeParse({
				byteLength: 1,
				contentBase64: '***',
				eof: true,
				kind: 'content',
				totalLength: 1,
			}).success,
		).toBe(false);
		expect(
			PortalCatalogSourceManifestSchema.safeParse({
				bundleByteLength: 1,
				bundleSha512: `sha512:${'b'.repeat(128)}`,
				definitionFingerprint: 'a'.repeat(128),
				files: [{ byteLength: 1, namespace: 'n', path: '../escape.ts', sha512: 'c'.repeat(128) }],
				generatorVersion: '1',
				namespaces: [],
				sdkContractVersion: '1',
			}).success,
		).toBe(false);
	});
});
