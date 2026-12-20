import { buildValidatedAkpJwks, type CustodyReader } from '#sign-in-core/signing-keys/index';
export async function readSignInJwksResponse(props: {
	readonly signingKeys: CustodyReader;
}): Promise<Response> {
	const result = await buildValidatedAkpJwks(props.signingKeys);
	return result.ok
		? Response.json(result.document, { headers: { 'cache-control': result.cacheControl } })
		: Response.json(
				{ error: 'service-unavailable' },
				{ status: 503, headers: { 'cache-control': 'no-store' } },
			);
}
