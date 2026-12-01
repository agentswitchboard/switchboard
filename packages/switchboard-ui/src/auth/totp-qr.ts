import { renderSVG } from 'uqr';

/**
 * Generates a data:image/svg+xml URI for 1Password-detectable <img> QR codes.
 * Permitted under Switchboard's existing strict CSP (`img-src 'self' data:`).
 */
export function buildTotpQrDataUri(totpUri: string): string {
	const svgMarkup = renderSVG(totpUri, {
		border: 2,
		blackColor: '#111317',
		whiteColor: '#ffffff',
	});
	return `data:image/svg+xml;utf8,${encodeURIComponent(svgMarkup)}`;
}
