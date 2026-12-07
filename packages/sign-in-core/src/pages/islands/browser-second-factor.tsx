import type { SecondFactorCode } from '#sign-in-core/pages/islands/organization-admin-calls';

const secondFactorVerificationPaths = {
	app: '/api/auth/two-factor/verify-totp',
	recovery: '/api/auth/two-factor/verify-backup-code',
} as const satisfies Record<SecondFactorCode['factor'], string>;

export async function verifySecondFactor(factor: SecondFactorCode): Promise<boolean> {
	try {
		const response = await fetch(secondFactorVerificationPaths[factor.factor], {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ code: factor.code }),
		});
		return response.ok;
	} catch {
		return false;
	}
}
