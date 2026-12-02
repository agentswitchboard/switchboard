import { renderSVG } from 'uqr';

/**
 * Generates an SVG QR code encoded as a data:image/svg+xml URI so the browser
 * renders it inside a standard <img> tag (compatible with 1Password / iOS
 * scanner and strict img-src 'self' data: CSP without inline SVG injection).
 */
export function buildTotpQrDataUri(totpUri: string): string {
	const svg = renderSVG(totpUri, {
		border: 2,
		ecc: 'M',
		pixelSize: 8,
		whiteColor: '#FFFFFF',
		blackColor: '#111418',
	});
	return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
