import { describe, expect, it } from 'vitest';

import {
	loadOAuthApprovalAssetBundle,
	oauthApprovalAssetManifestSchema,
	oauthApprovalFontAssetNames,
} from './index.js';

describe('OAuth approval asset bundle font manifest contract (F6)', () => {
	it('exposes explicit fontAssetNames and embeds every ./fonts/ asset referenced by oauth.css', async () => {
		const bundle = await loadOAuthApprovalAssetBundle();

		// Strict manifest schema remains backward-compatible ({ css, javascript } only).
		expect(oauthApprovalAssetManifestSchema.parse(bundle.manifest)).toEqual(bundle.manifest);

		expect(bundle.fontAssetNames.length).toBeGreaterThan(0);
		expect(bundle.fontAssetNames).toEqual(oauthApprovalFontAssetNames);
		for (const fontName of bundle.fontAssetNames) {
			const bytes = bundle.files[fontName];
			expect(bytes, `missing bytes for ${fontName}`).toBeInstanceOf(Uint8Array);
			expect(bytes?.byteLength ?? 0, `empty bytes for ${fontName}`).toBeGreaterThan(0);
		}

		const cssBytes = bundle.files[bundle.manifest.css];
		expect(cssBytes).toBeInstanceOf(Uint8Array);
		const cssText = new TextDecoder().decode(cssBytes);
		const referencedFonts = [...cssText.matchAll(/url\(["']?\.\/(fonts\/[^"')]+)["']?\)/gu)].map(
			(match) => match[1] ?? '',
		);

		expect(referencedFonts.length).toBeGreaterThan(0);
		for (const fontAsset of referencedFonts) {
			expect(bundle.fontAssetNames).toContain(fontAsset);
			expect(bundle.files[fontAsset]).toBeInstanceOf(Uint8Array);
			expect(bundle.files[fontAsset]?.byteLength ?? 0).toBeGreaterThan(0);
		}
	});
});
