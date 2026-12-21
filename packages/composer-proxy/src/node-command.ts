import { isAbsolute } from 'node:path';

import type { ComposerProxyEnv } from './upstream-client.js';

type ComposerCommand =
	| { kind: 'help' }
	| { kind: 'refused'; error: 'invalid-arguments' | 'upstream-not-configured' }
	| { kind: 'serve'; socketPath: string; env: ComposerProxyEnv };

export function composerCommand(args: readonly string[], env: NodeJS.ProcessEnv): ComposerCommand {
	const [command, option, path] = args;
	if (args.length === 1 && (command === '--help' || command === '-h')) return { kind: 'help' };
	if (
		args.length !== 3 ||
		command !== 'serve' ||
		option !== '--socket' ||
		!path ||
		!isAbsolute(path)
	)
		return { kind: 'refused', error: 'invalid-arguments' };
	const { OPENROUTER_API_KEY, COMPOSER_UPSTREAM_URL, COMPOSER_MODEL } = env;
	if (!OPENROUTER_API_KEY?.trim()) return { kind: 'refused', error: 'upstream-not-configured' };
	return {
		kind: 'serve',
		socketPath: path,
		env: {
			OPENROUTER_API_KEY,
			...(COMPOSER_UPSTREAM_URL ? { COMPOSER_UPSTREAM_URL } : {}),
			...(COMPOSER_MODEL ? { COMPOSER_MODEL } : {}),
		},
	};
}
