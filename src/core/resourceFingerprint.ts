import { createHash } from 'crypto';
import { createReadStream } from 'fs';
import { stat } from 'fs/promises';

/**
 * Hashing is only used to find duplicate attachments. Large files are skipped
 * (rather than read fully) to keep the scan responsive.
 */
export const MAX_HASH_BYTES = 128 * 1024 * 1024;

/** Actual on-disk size, used to pre-filter candidates without reading contents. */
export async function fileSize(filePath: string): Promise<number | null> {
	try {
		const info = await stat(filePath);
		return info.isFile() && info.size > 0 ? info.size : null;
	} catch {
		return null;
	}
}

export async function hashFile(filePath: string, maxBytes = MAX_HASH_BYTES): Promise<string | null> {
	try {
		const info = await stat(filePath);
		if (!info.isFile() || info.size <= 0 || info.size > maxBytes) return null;

		return await new Promise<string | null>((resolve, reject) => {
			const hash = createHash('sha256');
			const stream = createReadStream(filePath, { highWaterMark: 1024 * 1024 });
			stream.on('data', chunk => hash.update(chunk));
			stream.on('error', reject);
			stream.on('end', () => resolve(hash.digest('hex')));
		});
	} catch {
		return null;
	}
}
