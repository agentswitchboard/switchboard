import { X509Certificate } from 'node:crypto';

import { expect, it } from 'vitest';

import { createSplitOriginCertificate } from '#sign-in-test-support/test-fixtures/split-origin-certificate';

it('creates an in-memory certificate for all three loopback sibling names with a pinned SPKI', () => {
	const result = createSplitOriginCertificate();
	const certificate = new X509Certificate(result.certificate);
	expect(certificate.checkHost('app.switchboard.test')).toBe('app.switchboard.test');
	expect(certificate.checkHost('auth.switchboard.test')).toBe('auth.switchboard.test');
	expect(certificate.checkHost('central.switchboard.test')).toBe('central.switchboard.test');
	expect(certificate.checkHost('evil.invalid')).toBeUndefined();
	expect(certificate.validFromDate.getTime()).toBe(Date.UTC(2025, 0, 1));
	expect(certificate.validToDate.getTime()).toBe(Date.UTC(2035, 0, 1));
	expect(certificate.keyUsage).toContain('1.3.6.1.5.5.7.3.1');
	expect(result.spkiSha256).toMatch(/^[A-Za-z0-9+/]{43}=$/u);
});
