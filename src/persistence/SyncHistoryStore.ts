import * as fs from 'fs';
import * as path from 'path';
import joplin from 'api';
import { SyncSession } from '../shared/types';
import { NoteSnapshotEntry } from '../core/syncDiff';
import { Logger } from '../logger';

const HISTORY_FILE = 'sync-history.v1.json';
const SNAPSHOT_FILE = 'sync-snapshot.v1.json';
const MAX_HISTORY_BYTES = 8 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024;

interface StoredHistory {
	schemaVersion: 1;
	sessions: SyncSession[];
}

export interface SyncSnapshot {
	at: number;
	notes: NoteSnapshotEntry[];
}

interface StoredSnapshot extends SyncSnapshot {
	schemaVersion: 1;
}

/**
 * Persists sync sessions and the last note snapshot in the plugin data directory.
 *
 * Everything is best effort: a missing/corrupt file just means the panel starts
 * empty and the next sync creates a fresh baseline. Notes are never touched.
 */
export class SyncHistoryStore {
	constructor(private logger: Logger) {}

	async loadSessions(): Promise<SyncSession[]> {
		const filePath = await this.dataPath(HISTORY_FILE);
		if (!filePath) return [];

		try {
			const stat = fs.statSync(filePath);
			if (stat.size > MAX_HISTORY_BYTES) {
				this.logger.warn('sync history file too large, ignoring', stat.size);
				return [];
			}
			const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<StoredHistory>;
			if (parsed?.schemaVersion !== 1 || !Array.isArray(parsed.sessions)) return [];
			return parsed.sessions.filter(session => (
				session
				&& typeof session.id === 'string'
				&& typeof session.finishedAt === 'number'
				&& typeof session.startedAt === 'number'
				&& Array.isArray(session.changes)
				&& !!session.counts
			));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
				this.logger.warn('could not load sync history', error);
			}
			return [];
		}
	}

	async saveSessions(sessions: SyncSession[]): Promise<void> {
		const filePath = await this.dataPath(HISTORY_FILE);
		if (!filePath) return;

		try {
			const payload: StoredHistory = { schemaVersion: 1, sessions };
			const serialized = JSON.stringify(payload);
			if (serialized.length > MAX_HISTORY_BYTES) {
				this.logger.warn('sync history too large, not saving', serialized.length);
				return;
			}
			await this.ensureDir(filePath);
			await fs.promises.writeFile(filePath, serialized, 'utf8');
		} catch (error) {
			this.logger.warn('could not save sync history', error);
		}
	}

	async loadSnapshot(): Promise<SyncSnapshot | null> {
		const filePath = await this.dataPath(SNAPSHOT_FILE);
		if (!filePath) return null;

		try {
			const stat = fs.statSync(filePath);
			if (stat.size > MAX_SNAPSHOT_BYTES) {
				this.logger.warn('sync snapshot too large, ignoring', stat.size);
				return null;
			}
			const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<StoredSnapshot>;
			if (parsed?.schemaVersion !== 1 || typeof parsed.at !== 'number' || !Array.isArray(parsed.notes)) return null;
			return { at: parsed.at, notes: parsed.notes as NoteSnapshotEntry[] };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
				this.logger.warn('could not load sync snapshot', error);
			}
			return null;
		}
	}

	async saveSnapshot(snapshot: SyncSnapshot): Promise<void> {
		const filePath = await this.dataPath(SNAPSHOT_FILE);
		if (!filePath) return;

		try {
			const payload: StoredSnapshot = { schemaVersion: 1, ...snapshot };
			const serialized = JSON.stringify(payload);
			if (serialized.length > MAX_SNAPSHOT_BYTES) {
				this.logger.warn('sync snapshot too large, not saving', serialized.length);
				return;
			}
			await this.ensureDir(filePath);
			await fs.promises.writeFile(filePath, serialized, 'utf8');
		} catch (error) {
			this.logger.warn('could not save sync snapshot', error);
		}
	}

	async clearSessions(): Promise<void> {
		await this.unlink(HISTORY_FILE);
	}

	async clearAll(): Promise<void> {
		await Promise.all([
			this.unlink(HISTORY_FILE),
			this.unlink(SNAPSHOT_FILE),
		]);
	}

	private async unlink(fileName: string): Promise<void> {
		const filePath = await this.dataPath(fileName);
		if (!filePath) return;
		try {
			await fs.promises.unlink(filePath);
		} catch {
			// Nothing to clear.
		}
	}

	private async ensureDir(filePath: string): Promise<void> {
		await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
	}

	private async dataPath(fileName: string): Promise<string | null> {
		try {
			const dataDir = await joplin.plugins.dataDir();
			return path.join(dataDir, fileName);
		} catch (error) {
			this.logger.warn('could not resolve plugin data directory', error);
			return null;
		}
	}
}
