import { queryFamily } from './request-family';

export const requestFamily = queryFamily('/api/auth/switchboard/end-session', () => ({
	end_session_proof: 'invalid-proof',
	post_logout_redirect_uri: 'https://app.switchboard.test/',
}));
