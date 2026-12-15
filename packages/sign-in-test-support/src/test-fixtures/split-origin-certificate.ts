import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto';

/** Test-only X.509 v3 / EC P-256 certificate; private material stays in memory. */
export function createSplitOriginCertificate(now: number): {
	readonly certificate: string;
	readonly privateKey: string;
	readonly spkiSha256: string;
} {
	function der(tag: number, content: Buffer): Buffer {
		const lengths: number[] = [];
		let remaining = content.length;
		while (remaining > 0) {
			lengths.unshift(remaining & 255);
			remaining >>>= 8;
		}
		const length =
			content.length < 128
				? Buffer.from([content.length])
				: Buffer.from([128 + lengths.length, ...lengths]);
		return Buffer.concat([Buffer.from([tag]), length, content]);
	}
	const sequence = (...parts: Buffer[]): Buffer => der(0x30, Buffer.concat(parts));
	const oid = (hex: string): Buffer => der(0x06, Buffer.from(hex, 'hex'));
	const algorithm = sequence(oid('2a8648ce3d040302'));
	const name = sequence(
		der(0x31, sequence(oid('550403'), der(0x0c, Buffer.from('Switchboard loopback fixture')))),
	);
	function utcTime(milliseconds: number): Buffer {
		const date = new Date(milliseconds);
		return der(
			0x17,
			Buffer.from(
				[
					date.getUTCFullYear() % 100,
					date.getUTCMonth() + 1,
					date.getUTCDate(),
					date.getUTCHours(),
					date.getUTCMinutes(),
					date.getUTCSeconds(),
				]
					.map((value) => String(value).padStart(2, '0'))
					.join('') + 'Z',
			),
		);
	}
	const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
	const spki = keys.publicKey.export({ format: 'der', type: 'spki' });
	const subjectAltNames = sequence(
		...['auth.switchboard.test', 'app.switchboard.test', 'central.switchboard.test'].map(
			(hostname) => der(0x82, Buffer.from(hostname)),
		),
		der(0x87, Buffer.from([127, 0, 0, 1])),
	);
	const extensions = der(
		0xa3,
		sequence(
			sequence(oid('551d11'), der(0x04, subjectAltNames)),
			sequence(oid('551d25'), der(0x04, sequence(oid('2b06010505070301')))),
		),
	);
	const tbs = sequence(
		der(0xa0, der(0x02, Buffer.from([2]))),
		der(0x02, Buffer.concat([Buffer.from([1]), randomBytes(16)])),
		algorithm,
		name,
		sequence(utcTime(now - 86_400_000), utcTime(now + 86_400_000)),
		name,
		spki,
		extensions,
	);
	const signed = sign('sha256', tbs, keys.privateKey);
	const bytes = sequence(tbs, algorithm, der(0x03, Buffer.concat([Buffer.from([0]), signed])));
	const certificate =
		'-----BEGIN CERTIFICATE-----\n' +
		(bytes.toString('base64').match(/.{1,64}/gu) ?? []).join('\n') +
		'\n-----END CERTIFICATE-----\n';
	const parsed = new X509Certificate(certificate);
	if (
		!parsed.verify(keys.publicKey) ||
		['auth.switchboard.test', 'app.switchboard.test', 'central.switchboard.test'].some(
			(hostname) => parsed.checkHost(hostname) !== hostname,
		)
	)
		throw new Error('Loopback certificate self-check failed');
	return {
		certificate,
		privateKey: keys.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
		spkiSha256: createHash('sha256').update(spki).digest('base64'),
	};
}
