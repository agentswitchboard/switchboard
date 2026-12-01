import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	root: fileURLToPath(new URL('.', import.meta.url)),
	plugins: [tailwindcss()],
	resolve: {
		alias: {
			'@switchboard-ui': fileURLToPath(new URL('./src', import.meta.url)),
		},
	},
	build: {
		outDir: 'dist/preview',
		emptyOutDir: false,
	},
	server: {
		host: '127.0.0.1',
		port: 4174,
	},
});
