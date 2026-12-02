import * as fs from 'fs';
import * as path from 'path';
import joplin from 'api';
import { SyncChangeKind, SyncEntityCounts, SyncEntityCountsByType, SyncEntityType, SyncItemChange, SyncSession } from '../shared/types';
import { SyncEntitySnapshotEntry } from '../core/syncDiff';
import { Logger } from '../logger';

const HISTORY_FILE = 'sync-history.v2.json';
const SNAPSHOT_FILE = 'sync-snapshot.v2.json';
const LEGACY_FILES = ['sync-history.v1.json', 'sync-snapshot.v1.json'];
const LEGACY_HISTORY_FILE = 'sync-history.v1.json';
const LEGACY_SNAPSHOT_FILE = 'sync-snapshot.v1.json';
const MAX_HISTORY_BYTES = 8 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024;

interface StoredHistory {
	schemaVersion: 2;
	sessions: SyncSession[];
}

export interface SyncSnapshot {
	at: number;
	entities: Partial<Record<SyncEntityType, SyncEntitySnapshotEntry[]>>;
}

interface StoredSnapshot extends SyncSnapshot {
	schemaVersion: 2;
}

/**
 * Persists sync sessions and the last entity snapshot in the plugin data directory.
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
			if (parsed?.schemaVersion !== 2 || !Array.isArray(parsed.sessions)) return [];
			return parsed.sessions.filter(session => (
				session
				&& typeof session.id === 'string'
				&& typeof session.finishedAt === 'number'
				&& typeof session.startedAt === 'number'
				&& Array.isArray(session.changes)
				&& !!session.counts
			)).map(session => this.normalizeSession(session));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
				this.logger.warn('could not load sync history', error);
			}
		}

		return this.loadLegacySessions();
	}

	/** v0.7.8 sessions only had note counts/changes; convert them for the new per-type model. */
	private async loadLegacySessions(): Promise<SyncSession[]> {
		const filePath = await this.dataPath(LEGACY_HISTORY_FILE);
		if (!filePath) return [];

		try {
			const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
				sessions?: {
					id?: unknown;
					startedAt?: unknown;
					finishedAt?: unknown;
					durationMs?: unknown;
					withErrors?: unknown;
					baselineAt?: unknown;
					counts?: Record<string, unknown>;
					changes?: { noteId?: unknown; title?: unknown; folderTitle?: unknown; kind?: unknown; updatedTime?: unknown }[];
					changesTruncated?: unknown;
				}[];
			};
			if (!Array.isArray(parsed?.sessions)) return [];

			const zeros = (): SyncEntityCounts => ({ created: 0, updated: 0, trashed: 0, restored: 0, deleted: 0 });
			const count = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? value : 0;

			return parsed.sessions
				.filter(session => typeof session.id === 'string' && typeof session.finishedAt === 'number')
				.map(session => {
					const oldCounts = session.counts ?? {};
					const counts: SyncEntityCountsByType = {
						note: {
							created: count(oldCounts.created),
							updated: count(oldCounts.updated),
							trashed: count(oldCounts.trashed),
							restored: count(oldCounts.restored),
							deleted: count(oldCounts.deleted),
						},
						folder: zeros(),
						tag: zeros(),
						resource: zeros(),
						revision: zeros(),
					};

					const kinds = new Set<SyncChangeKind>(['created', 'updated', 'trashed', 'restored', 'deleted']);
					const changes: SyncItemChange[] = (session.changes ?? [])
						.filter(change => typeof change.noteId === 'string')
						.map(change => ({
							id: change.noteId as string,
							type: 'note' as SyncEntityType,
							title: typeof change.title === 'string' ? change.title : '',
							detail: typeof change.folderTitle === 'string' ? change.folderTitle : '',
							kind: kinds.has(change.kind as SyncChangeKind) ? change.kind as SyncChangeKind : 'updated',
							updatedTime: count(change.updatedTime),
						}));

					return this.normalizeSession({
						id: session.id as string,
						startedAt: count(session.startedAt),
						finishedAt: count(session.finishedAt),
						durationMs: count(session.durationMs),
						withErrors: session.withErrors === true,
						baselineAt: typeof session.baselineAt === 'number' ? session.baselineAt : null,
						counts,
						changes,
						changesTruncated: session.changesTruncated === true,
						baselineMissingTypes: session.baselineAt === null ? ['note'] : [],
					});
				});
		} catch {
			return [];
		}
	}

	async saveSessions(sessions: SyncSession[]): Promise<void> {
		const filePath = await this.dataPath(HISTORY_FILE);
		if (!filePath) return;

		try {
			const payload: StoredHistory = { schemaVersion: 2, sessions };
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
		if (filePath) {
			try {
				const stat = fs.statSync(filePath);
				if (stat.size > MAX_SNAPSHOT_BYTES) {
					this.logger.warn('sync snapshot too large, ignoring', stat.size);
					return null;
				}
				const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<StoredSnapshot>;
				if (parsed?.schemaVersion === 2 && typeof parsed.at === 'number' && parsed.entities) {
					return { at: parsed.at, entities: parsed.entities };
				}
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
					this.logger.warn('could not load sync snapshot', error);
				}
			}
		}

		return this.loadLegacySnapshot();
	}

	/** v0.7.8 only stored note metadata; keep it as the note baseline after upgrading. */
	private async loadLegacySnapshot(): Promise<SyncSnapshot | null> {
		const filePath = await this.dataPath(LEGACY_SNAPSHOT_FILE);
		if (!filePath) return null;

		try {
			const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
				at?: unknown;
				notes?: { id?: unknown; title?: unknown; parentId?: unknown; updatedTime?: unknown; deletedTime?: unknown }[];
			};
			if (typeof parsed?.at !== 'number' || !Array.isArray(parsed.notes)) return null;

			const notes: SyncEntitySnapshotEntry[] = parsed.notes
				.filter(note => typeof note.id === 'string')
				.map(note => ({
					id: note.id as string,
					title: typeof note.title === 'string' ? note.title : '',
					parentId: typeof note.parentId === 'string' ? note.parentId : '',
					updatedTime: typeof note.updatedTime === 'number' ? note.updatedTime : 0,
					deletedTime: typeof note.deletedTime === 'number' ? note.deletedTime : 0,
					detail: '',
				}));

			return { at: parsed.at, entities: { note: notes } };
		} catch {
			return null;
		}
	}

	async saveSnapshot(snapshot: SyncSnapshot): Promise<void> {
		const filePath = await this.dataPath(SNAPSHOT_FILE);
		if (!filePath) return;

		try {
			const payload: StoredSnapshot = { schemaVersion: 2, ...snapshot };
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
			...LEGACY_FILES.map(file => this.unlink(file)),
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

	/** Older builds used the snapshot time as startedAt when onSyncStart was missed. */
	private normalizeSession(session: SyncSession): SyncSession {
		const suspect = session.baselineAt !== null
			&& session.startedAt === session.baselineAt
			&& session.durationMs > 60 * 60 * 1000;
		if (!suspect) return session;
		return { ...session, startedAt: session.finishedAt, durationMs: 0 };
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
