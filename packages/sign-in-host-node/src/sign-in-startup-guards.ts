import { link, lstat, mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export async function isPrivateCentralSocketDirectory(socketPath: string): Promise<boolean> {
	try {
		const directory = await lstat(dirname(socketPath));
		return (
			directory.isDirectory() &&
			directory.uid === process.getuid?.() &&
			(directory.mode & 0o077) === 0
		);
	} catch {
		return false;
	}
}

function isFilesystemError(error: unknown, code: string): boolean {
	return error instanceof Error && 'code' in error && error.code === code;
}

export async function pinPasskeyRelyingPartyId(
	stateDirectory: string,
	issuer: string,
): Promise<boolean> {
	const pinPath = join(stateDirectory, 'passkey-relying-party-id');
	const expected = `${new URL(issuer).hostname}\n`;
	try {
		return (await readFile(pinPath, 'utf8')) === expected;
	} catch (error) {
		if (!isFilesystemError(error, 'ENOENT')) throw error;
	}

	// Publish a complete file without replacing another startup's pin.
	await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
	const pendingDirectory = await mkdtemp(join(stateDirectory, '.passkey-pin-'));
	const pendingPin = join(pendingDirectory, 'pin');
	try {
		await writeFile(pendingPin, expected, { flag: 'wx', mode: 0o600 });
		try {
			await link(pendingPin, pinPath);
			return true;
		} catch (error) {
			if (!isFilesystemError(error, 'EEXIST')) throw error;
			return (await readFile(pinPath, 'utf8')) === expected;
		}
	} finally {
		await rm(pendingPin, { force: true });
		await rmdir(pendingDirectory);
	}
}
