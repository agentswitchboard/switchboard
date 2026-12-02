import { ownerReadyLocation } from '#sign-in-core/pages/factor-management-cards';

export { ownerReadyLocation };

export type FactorPageContent =
	| {
			readonly kind: 'enrollment';
			readonly totpURI: string;
			readonly secret: string;
			readonly backupCodes: readonly string[];
	  }
	| { readonly kind: 'recovery-codes'; readonly backupCodes: readonly string[] }
	| { readonly kind: 'refused' }
	| { readonly kind: 'limited' };

export function factorResponseTitle(content: FactorPageContent): string {
	switch (content.kind) {
		case 'enrollment':
			return 'Authenticator setup';
		case 'recovery-codes':
			return 'New recovery codes';
		case 'refused':
			return 'Confirmation is needed';
		case 'limited':
			return 'Too many attempts';
		default:
			return content satisfies never;
	}
}
