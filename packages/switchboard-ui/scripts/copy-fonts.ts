import { copyFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fontsDestination = path.join(packageRoot, 'dist', 'fonts');

const fontFiles = [
	{
		source: require.resolve('@fontsource-variable/inter/files/inter-latin-wght-normal.woff2'),
		target: 'inter-latin-wght-normal.woff2',
	},
	{
		source:
			require.resolve('@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2'),
		target: 'jetbrains-mono-latin-wght-normal.woff2',
	},
] as const;

await mkdir(fontsDestination, { recursive: true });
await Promise.all(
	fontFiles.map(async ({ source, target }) => {
		await copyFile(source, path.join(fontsDestination, target));
	}),
);
