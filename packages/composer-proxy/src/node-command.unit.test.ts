import { expect, it } from 'vitest';

import { composerCommand } from './node-command.js';

it.each(['--help', '-h'])('accepts %s without provider credentials', (flag) => {
	expect(composerCommand([flag], {})).toEqual({ kind: 'help' });
});
it('only serves an absolute socket with a configured provider', () => {
	const args = ['serve', '--socket', '/private/composer.sock'];
	const env = {
		OPENROUTER_API_KEY: 'synthetic-key',
		COMPOSER_MODEL: 'test',
		COMPOSER_UPSTREAM_URL: 'http://127.0.0.1/',
	};
	expect(composerCommand(args, {})).toEqual({ kind: 'refused', error: 'upstream-not-configured' });
	expect(composerCommand(['serve', '--socket', 'relative'], env)).toEqual({
		kind: 'refused',
		error: 'invalid-arguments',
	});
	expect(composerCommand(args, { ...env, OTHER: 'ignored' })).toEqual({
		kind: 'serve',
		env,
		socketPath: args[2],
	});
});
