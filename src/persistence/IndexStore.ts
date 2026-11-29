import * as fs from 'fs';
import * as path from 'path';
import joplin from 'api';
import { LinkIndex } from '../core/LinkIndex';
import { Logger } from '../logger';

const FILE_NAME = 'index.v1.json';
const MAX_CACHE_SIZE = 32 * 1024 * 1024;

/**
 * Persists the link index in the plugin data directory.
 *
 * Desktop-only (the plugin only supports desktop); every operation is best
 * effort - a missing or corrupt cache simply means the index is rebuilt.
 */
export class IndexStore {
	constructor(private logger: Logger) {}

	async load(): Promise<LinkIndex | null> {
		const filePath = await this.filePath();
		if (!filePath) return null;

		try {
			const stat = fs.statSync(filePath);
			if (stat.size > MAX_CACHE_SIZE) {
				this.logger.warn('index cache too large, ignoring', stat.size);
				return null;
			}
			const raw = fs.readFileSync(filePath, 'utf8');
			const index = LinkIndex.fromJSON(JSON.parse(raw));
			if (!index) this.logger.warn('index cache has an incompatible format');
			return index;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
				this.logger.warn('could not load index cache', error);
			}
			return null;
		}
	}

	async save(index: LinkIndex): Promise<void> {
		const filePath = await this.filePath();
		if (!filePath) return;

		try {
			const serialized = JSON.stringify(index.toJSON());
			await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
			await fs.promises.writeFile(filePath, serialized, 'utf8');
		} catch (error) {
			this.logger.warn('could not save index cache', error);
		}
	}

	async clear(): Promise<void> {
		const filePath = await this.filePath();
		if (!filePath) return;
		try {
			await fs.promises.unlink(filePath);
		} catch {
			// Nothing to clear.
		}
	}

	private async filePath(): Promise<string | null> {
		try {
			const dataDir = await joplin.plugins.dataDir();
			return path.join(dataDir, FILE_NAME);
		} catch (error) {
			this.logger.warn('could not resolve plugin data directory', error);
			return null;
		}
	}
}
