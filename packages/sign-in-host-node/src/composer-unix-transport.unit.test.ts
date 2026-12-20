import { expect, it } from 'vitest';

import { createComposerUnixTransport } from '#sign-in-host-node/composer-unix-transport';

it('requires an absolute socket and uses the plain HTTP compose route', () => {
	expect(() => createComposerUnixTransport('relative')).toThrow();
	expect(createComposerUnixTransport('/private/composer.sock')).toMatchObject({
		kind: 'http',
		upstreamUrl: 'http://composer-proxy.internal/compose',
	});
});
