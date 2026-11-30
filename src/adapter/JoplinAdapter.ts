import joplin from 'api';
import { RevisionRecord, TreeNote } from '../shared/types';

export interface SelectedNote {
	id: string;
	title: string;
	body: string;
	folderId: string;
	encrypted: boolean;
	updatedTime: number;
	inTrash: boolean;
}

export interface NoteRecord {
	id: string;
	title: string;
	parentId: string;
	updatedTime: number;
	body: string;
	deleted: boolean;
	deletedTime: number;
}

export interface NotePage {
	items: NoteRecord[];
	hasMore: boolean;
}

export interface FolderRecord {
	id: string;
	title: string;
	parentId: string;
	deletedTime: number;
	updatedTime: number;
}

export interface JumpTarget {
	slug: string;
	rawText: string;
	/** True when `rawText` occurs exactly once in the note, making text-based scrolling safe. */
	uniqueText: boolean;
}

export interface JumpResult {
	attempted: string[];
}

/**
 * Single wrapper around the Joplin plugin API.
 *
 * Keeping every `joplin.*` call here means the core/feature code stays testable
 * and the API quirks (`scrollToHash` silently doing nothing, `openItem` URL
 * format, ...) are documented in one place.
 */
export class JoplinAdapter {
	async selectedNote(): Promise<SelectedNote | null> {
		// NoteEntity is imported from Joplin's internal database types, which are
		// not shipped with the plugin API declarations, so the shape is cast here.
		const note = await joplin.workspace.selectedNote() as unknown as Record<string, unknown> | null;
		if (!note || typeof note.id !== 'string') return null;

		return {
			id: note.id,
			title: typeof note.title === 'string' ? note.title : '',
			body: typeof note.body === 'string' ? note.body : '',
			folderId: typeof note.parent_id === 'string' ? note.parent_id : '',
			encrypted: !!note.encryption_applied,
			updatedTime: typeof note.updated_time === 'number' ? note.updated_time : 0,
			inTrash: typeof note.deleted_time === 'number' && note.deleted_time > 0,
		};
	}

	/**
	 * Jumps to a heading, trying the anchor first and falling back to text
	 * scrolling. `scrollToHash` does not report failure, so the text fallback is
	 * only used when the heading text is unique in the note (otherwise it could
	 * scroll to the wrong occurrence).
	 */
	async jumpToHeading(target: JumpTarget): Promise<JumpResult> {
		const attempted: string[] = [];

		if (target.slug) {
			try {
				await joplin.commands.execute('scrollToHash', target.slug);
				attempted.push('hash');
			} catch (error) {
				// No note open, or the command is unavailable in the current layout.
			}
		}

		if (target.uniqueText && target.rawText) {
			try {
				await joplin.commands.execute('editor.scrollToText', { text: target.rawText });
				attempted.push('text');
			} catch (error) {
				// ignored: the anchor attempt may already have worked
			}
		}

		return { attempted };
	}

	async openNote(noteId: string, hash?: string): Promise<void> {
		const url = hash ? `:/${noteId}#${hash}` : `:/${noteId}`;
		await joplin.commands.execute('openItem', url);
	}

	/** One page of notes, newest first. Bodies are included for link parsing. */
	async notesPage(page: number, limit = 100, includeBody = true, includeDeleted = false): Promise<NotePage> {
		const fields = includeBody
			? ['id', 'title', 'body', 'parent_id', 'updated_time', 'deleted_time']
			: ['id', 'title', 'parent_id', 'updated_time', 'deleted_time'];

		const result = await joplin.data.get(['notes'], {
			page,
			limit,
			order_by: 'updated_time',
			order_dir: 'DESC',
			fields,
			...(includeDeleted ? { include_deleted: '1' } : {}),
		});

		const items = Array.isArray(result?.items) ? result.items : [];
		return {
			items: items.map(toNoteRecord),
			hasMore: typeof result?.has_more === 'boolean' ? result.has_more : items.length >= limit,
		};
	}

	/** All notes, bodies omitted (used to resolve history titles cheaply). */
	async allNotes(includeDeleted = false): Promise<NoteRecord[]> {
		const output: NoteRecord[] = [];
		for (let page = 1; page <= 200; page++) {
			const { items, hasMore } = await this.notesPage(page, 100, false, includeDeleted);
			for (const note of items) {
				if (note.id) output.push(note);
			}
			if (!hasMore || items.length === 0) break;
		}
		return output;
	}

	async noteById(noteId: string): Promise<NoteRecord | null> {
		if (!/^[0-9a-fA-F]{32}$/.test(noteId)) return null;
		try {
			const result = await joplin.data.get(['notes', noteId], {
				fields: ['id', 'title', 'body', 'parent_id', 'updated_time', 'deleted_time'],
			});
			if (!result || typeof result.id !== 'string') return null;
			const note = toNoteRecord(result);
			return note.deleted ? null : note;
		} catch {
			// Note doesn't exist (deleted or wrong id).
			return null;
		}
	}

	async listFolders(includeDeleted = false): Promise<FolderRecord[]> {
		const output: FolderRecord[] = [];
		for (let page = 1; page <= 50; page++) {
			const result = await joplin.data.get(['folders'], {
				page,
				limit: 100,
				fields: ['id', 'title', 'parent_id', 'deleted_time', 'updated_time'],
				...(includeDeleted ? { include_deleted: '1' } : {}),
			});
			const items = Array.isArray(result?.items) ? result.items : [];
			for (const item of items) {
				if (typeof item?.id !== 'string') continue;
				output.push({
					id: item.id,
					title: typeof item.title === 'string' ? item.title : '',
					parentId: typeof item.parent_id === 'string' ? item.parent_id : '',
					deletedTime: typeof item.deleted_time === 'number' ? item.deleted_time : 0,
					updatedTime: typeof item.updated_time === 'number' ? item.updated_time : 0,
				});
			}
			const hasMore = typeof result?.has_more === 'boolean' ? result.has_more : items.length >= 100;
			if (!hasMore) break;
		}
		return output;
	}

	async listTags(): Promise<{ id: string; title: string }[]> {
		return this.listSimple('tags', ['id', 'title']);
	}

	/** Tags with update times, used by sync history. */
	async listTagsDetailed(): Promise<{ id: string; title: string; updatedTime: number }[]> {
		const output: { id: string; title: string; updatedTime: number }[] = [];

		for (let page = 1; page <= 100; page++) {
			const result = await joplin.data.get(['tags'], {
				page,
				limit: 100,
				fields: ['id', 'title', 'updated_time'],
			});

			const items = Array.isArray(result?.items) ? result.items : [];
			for (const item of items) {
				if (typeof item?.id !== 'string') continue;
				output.push({
					id: item.id,
					title: typeof item.title === 'string' ? item.title : '',
					updatedTime: typeof item.updated_time === 'number' ? item.updated_time : 0,
				});
			}

			const hasMore = typeof result?.has_more === 'boolean' ? result.has_more : items.length >= 100;
			if (!hasMore) break;
		}

		return output;
	}

	async listResources(): Promise<{ id: string; title: string }[]> {
		return this.listSimple('resources', ['id', 'title']);
	}

	/** Note ids that carry a tag. */
	async tagNotes(tagId: string): Promise<string[]> {
		if (!/^[0-9a-fA-F]{32}$/.test(tagId)) return [];
		const ids: string[] = [];

		for (let page = 1; page <= 200; page++) {
			const result = await joplin.data.get(['tags', tagId, 'notes'], { page, limit: 100, fields: ['id'] });
			const items = Array.isArray(result?.items) ? result.items : [];
			for (const item of items) if (typeof item?.id === 'string') ids.push(item.id);
			const hasMore = typeof result?.has_more === 'boolean' ? result.has_more : items.length >= 100;
			if (!hasMore) break;
		}

		return ids;
	}

	/** Tag ids attached to a note (used for incremental updates). */
	async noteTagIds(noteId: string): Promise<string[]> {
		if (!/^[0-9a-fA-F]{32}$/.test(noteId)) return [];
		try {
			const result = await joplin.data.get(['notes', noteId, 'tags'], { fields: ['id'] });
			const items = Array.isArray(result?.items) ? result.items : [];
			return items.map((item: { id?: unknown }) => item?.id).filter((id: unknown): id is string => typeof id === 'string');
		} catch {
			return [];
		}
	}

	/** Notes inside a folder, newest first. */
	async folderNotes(folderId: string, page = 1, limit = 100): Promise<{ notes: TreeNote[]; hasMore: boolean }> {
		if (!/^[0-9a-fA-F]{32}$/.test(folderId)) return { notes: [], hasMore: false };

		const result = await joplin.data.get(['folders', folderId, 'notes'], {
			page,
			limit,
			order_by: 'updated_time',
			order_dir: 'DESC',
			fields: ['id', 'title', 'parent_id', 'is_todo', 'todo_completed', 'updated_time', 'deleted_time'],
		});

		const items = Array.isArray(result?.items) ? result.items : [];
		const notes: TreeNote[] = [];
		for (const item of items) {
			if (typeof item?.id !== 'string') continue;
			if (typeof item.deleted_time === 'number' && item.deleted_time > 0) continue;
			notes.push({
				id: item.id,
				title: typeof item.title === 'string' ? item.title : '',
				parentId: typeof item.parent_id === 'string' ? item.parent_id : folderId,
				isTodo: !!item.is_todo,
				todoCompleted: !!item.todo_completed,
				updatedTime: typeof item.updated_time === 'number' ? item.updated_time : 0,
			});
		}

		return {
			notes,
			hasMore: typeof result?.has_more === 'boolean' ? result.has_more : items.length >= limit,
		};
	}

	/** Folder id of a note (only the parent_id field is fetched). */
	async noteParentId(noteId: string): Promise<string> {
		if (!/^[0-9a-fA-F]{32}$/.test(noteId)) return '';
		try {
			const result = await joplin.data.get(['notes', noteId], { fields: ['id', 'parent_id'] });
			return typeof result?.parent_id === 'string' ? result.parent_id : '';
		} catch {
			return '';
		}
	}

	/** Selects a notebook. `openItem` handles folders too; failures are non-fatal. */
	async openFolder(folderId: string): Promise<boolean> {
		if (!/^[0-9a-fA-F]{32}$/.test(folderId)) return false;
		try {
			await joplin.commands.execute('openItem', `:/${folderId}`);
			return true;
		} catch {
			return false;
		}
	}

	/** Opens a note, then scrolls to `text` once the editor has loaded it. */
	async openNoteAndScroll(noteId: string, text?: string): Promise<void> {
		await this.openNote(noteId);
		if (!text) return;

		for (const delay of [150, 400, 900]) {
			await new Promise(resolve => setTimeout(resolve, delay));
			try {
				await joplin.commands.execute('editor.scrollToText', { text });
				return;
			} catch {
				// Editor not ready yet; retry.
			}
		}
	}

	private async listSimple(path: 'tags' | 'resources', fields: string[]): Promise<{ id: string; title: string }[]> {
		const output: { id: string; title: string }[] = [];

		for (let page = 1; page <= 200; page++) {
			const result = await joplin.data.get([path], { page, limit: 100, fields });
			const items = Array.isArray(result?.items) ? result.items : [];
			for (const item of items) {
				if (typeof item?.id !== 'string') continue;
				output.push({ id: item.id, title: typeof item.title === 'string' ? item.title : '' });
			}
			const hasMore = typeof result?.has_more === 'boolean' ? result.has_more : items.length >= 100;
			if (!hasMore) break;
		}

		return output;
	}

	/** Notes currently in the trash. */
	async trashNotes(): Promise<{ id: string; title: string; parentId: string; deletedTime: number; updatedTime: number }[]> {
		const output: { id: string; title: string; parentId: string; deletedTime: number; updatedTime: number }[] = [];

		for (let page = 1; page <= 200; page++) {
			const result = await joplin.data.get(['notes'], {
				page,
				limit: 100,
				include_deleted: '1',
				fields: ['id', 'title', 'parent_id', 'deleted_time', 'updated_time'],
			});

			const items = Array.isArray(result?.items) ? result.items : [];
			for (const item of items) {
				if (typeof item?.id !== 'string') continue;
				if (typeof item.deleted_time !== 'number' || item.deleted_time <= 0) continue;
				output.push({
					id: item.id,
					title: typeof item.title === 'string' ? item.title : '',
					parentId: typeof item.parent_id === 'string' ? item.parent_id : '',
					deletedTime: item.deleted_time,
					updatedTime: typeof item.updated_time === 'number' ? item.updated_time : 0,
				});
			}

			const hasMore = typeof result?.has_more === 'boolean' ? result.has_more : items.length >= 100;
			if (!hasMore) break;
		}

		return output.sort((a, b) => b.deletedTime - a.deletedTime);
	}

	/** Reads a (possibly trashed) note for the read-only preview. */
	async notePreview(noteId: string): Promise<{ id: string; title: string; body: string; truncated: boolean; deletedTime: number } | null> {
		try {
			const result = await joplin.data.get(['notes', noteId], {
				fields: ['id', 'title', 'body', 'deleted_time'],
				include_deleted: '1',
			});
			if (!result || typeof result.id !== 'string') return null;
			const body = typeof result.body === 'string' ? result.body : '';
			return {
				id: result.id,
				title: typeof result.title === 'string' ? result.title : '',
				body: body.slice(0, 4000),
				truncated: body.length > 4000,
				deletedTime: typeof result.deleted_time === 'number' ? result.deleted_time : 0,
			};
		} catch {
			return null;
		}
	}

	async restoreNote(noteId: string): Promise<void> {
		await joplin.data.put(['notes', noteId], null, { deleted_time: 0 });
	}

	async deleteNotePermanently(noteId: string): Promise<void> {
		await joplin.data.delete(['notes', noteId], { permanent: '1' });
	}

	async restoreFolder(folderId: string): Promise<void> {
		await joplin.data.put(['folders', folderId], null, { deleted_time: 0 });
	}

	async deleteFolderPermanently(folderId: string): Promise<void> {
		await joplin.data.delete(['folders', folderId], { permanent: '1' });
	}

	/** All note revisions (the API has no batch endpoint, so every page is read once). */
	async listAllRevisions(): Promise<RevisionRecord[]> {
		const output: RevisionRecord[] = [];

		for (let page = 1; page <= 200; page++) {
			const result = await joplin.data.get(['revisions'], {
				page,
				limit: 100,
				fields: ['id', 'item_id', 'item_type', 'item_updated_time', 'updated_time'],
			});

			const items = Array.isArray(result?.items) ? result.items : [];
			for (const item of items) {
				if (typeof item?.id !== 'string' || typeof item.item_id !== 'string') continue;
				// 1 = ModelType.Note. Ignore any other item type defensively.
				if (typeof item.item_type === 'number' && item.item_type !== 1) continue;
				output.push({
					id: item.id,
					noteId: item.item_id,
					updatedTime: typeof item.item_updated_time === 'number'
						? item.item_updated_time
						: (typeof item.updated_time === 'number' ? item.updated_time : 0),
				});
			}

			const hasMore = typeof result?.has_more === 'boolean' ? result.has_more : items.length >= 100;
			if (!hasMore) break;
		}

		return output.sort((a, b) => b.updatedTime - a.updatedTime);
	}

	/** `reverseIndex` 0 = newest revision. */
	async restoreRevision(noteId: string, reverseIndex: number): Promise<void> {
		await joplin.commands.execute('restoreNoteRevision', noteId, reverseIndex);
	}

	async deleteRevision(revisionId: string): Promise<void> {
		await joplin.data.delete(['revisions', revisionId]);
	}

	async deleteNoteHistory(noteId: string): Promise<void> {
		await joplin.data.delete(['notes', noteId, 'revisions']);
	}

	async emptyTrash(): Promise<void> {
		await joplin.commands.execute('emptyTrash');
	}

	/** Full resource catalogue (size included) for the attachment manager. */
	async listResourcesDetailed(): Promise<{ id: string; title: string; mime: string; size: number; updatedTime: number }[]> {
		const output: { id: string; title: string; mime: string; size: number; updatedTime: number }[] = [];

		for (let page = 1; page <= 200; page++) {
			const result = await joplin.data.get(['resources'], {
				page,
				limit: 100,
				fields: ['id', 'title', 'mime', 'size', 'updated_time'],
			});

			const items = Array.isArray(result?.items) ? result.items : [];
			for (const item of items) {
				if (typeof item?.id !== 'string') continue;
				output.push({
					id: item.id,
					title: typeof item.title === 'string' ? item.title : '',
					mime: typeof item.mime === 'string' ? item.mime : '',
					size: typeof item.size === 'number' ? item.size : 0,
					updatedTime: typeof item.updated_time === 'number' ? item.updated_time : 0,
				});
			}

			const hasMore = typeof result?.has_more === 'boolean' ? result.has_more : items.length >= 100;
			if (!hasMore) break;
		}

		return output;
	}

	/** Notes currently in the trash, with bodies (used to protect attachments from wrong cleanup). */
	async trashNotesWithBodies(): Promise<{ id: string; title: string; body: string; deletedTime: number }[]> {
		const output: { id: string; title: string; body: string; deletedTime: number }[] = [];

		for (let page = 1; page <= 100; page++) {
			const result = await joplin.data.get(['notes'], {
				page,
				limit: 100,
				include_deleted: '1',
				fields: ['id', 'title', 'body', 'deleted_time'],
			});
			const items = Array.isArray(result?.items) ? result.items : [];
			for (const item of items) {
				if (typeof item?.id !== 'string') continue;
				if (typeof item.deleted_time !== 'number' || item.deleted_time <= 0) continue;
				output.push({
					id: item.id,
					title: typeof item.title === 'string' ? item.title : '',
					body: typeof item.body === 'string' ? item.body : '',
					deletedTime: item.deleted_time,
				});
			}
			const hasMore = typeof result?.has_more === 'boolean' ? result.has_more : items.length >= 100;
			if (!hasMore) break;
		}

		return output;
	}

	async noteForEditing(noteId: string): Promise<{ id: string; body: string; locked: boolean; encrypted: boolean } | null> {
		try {
			const result = await joplin.data.get(['notes', noteId], {
				fields: ['id', 'body', 'is_locked', 'encryption_applied', 'deleted_time'],
			});
			if (!result || typeof result.id !== 'string') return null;
			if (typeof result.deleted_time === 'number' && result.deleted_time > 0) return null;
			return {
				id: result.id,
				body: typeof result.body === 'string' ? result.body : '',
				locked: !!result.is_locked,
				encrypted: !!result.encryption_applied,
			};
		} catch {
			return null;
		}
	}

	async updateNoteBody(noteId: string, body: string): Promise<void> {
		await joplin.data.put(['notes', noteId], null, { body });
	}

	async resourcePath(resourceId: string): Promise<string | null> {
		try {
			const filePath = await joplin.data.resourcePath(resourceId);
			return typeof filePath === 'string' && filePath ? filePath : null;
		} catch {
			return null;
		}
	}

	async deleteResource(resourceId: string): Promise<void> {
		await joplin.data.delete(['resources', resourceId]);
	}

	async globalValues(keys: string[]): Promise<Record<string, unknown>> {
		const values = await joplin.settings.globalValues(keys);
		const output: Record<string, unknown> = {};
		keys.forEach((key, index) => {
			output[key] = values[index];
		});
		return output;
	}

	/** Simple confirmation dialog (plugin dialogs, not a native message box). */
	async confirm(message: string, confirmLabel = '确定'): Promise<boolean> {
		const handle = await joplin.views.dialogs.create(`ne-confirm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
		const safe = message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
		await joplin.views.dialogs.setHtml(handle, `<div style="padding:8px 4px;line-height:1.5">${safe}</div>`);
		await joplin.views.dialogs.setButtons(handle, [
			{ id: 'ok', title: confirmLabel },
			{ id: 'cancel', title: '取消' },
		]);
		const result = await joplin.views.dialogs.open(handle);
		return result?.id === 'ok';
	}

	async setSetting(key: string, value: unknown): Promise<void> {
		await joplin.settings.setValue(key, value);
	}

	async readPluginValues(keys: string[]): Promise<Record<string, unknown>> {
		return joplin.settings.values(keys);
	}
}

function toNoteRecord(raw: Record<string, unknown>): NoteRecord {
	const deletedTime = typeof raw.deleted_time === 'number' ? raw.deleted_time : 0;
	return {
		id: typeof raw.id === 'string' ? raw.id : '',
		title: typeof raw.title === 'string' ? raw.title : '',
		parentId: typeof raw.parent_id === 'string' ? raw.parent_id : '',
		updatedTime: typeof raw.updated_time === 'number' ? raw.updated_time : 0,
		body: typeof raw.body === 'string' ? raw.body : '',
		deleted: deletedTime > 0,
		deletedTime,
	};
}
