import { RevisionGroup, RevisionRecord, TrashPolicy } from '../shared/types';
import { DAY_MS } from './retention';

export interface RevisionNoteMeta {
	title: string;
	parentId: string;
	deleted: boolean;
}

export interface RevisionFolderMeta {
	title: string;
	deleted: boolean;
}

/**
 * Groups all revisions by note for the global history view.
 *
 * Revisions inside a group are kept newest-first so their array index is exactly
 * the `reverseIndex` expected by Joplin's `restoreNoteRevision` command. Groups
 * are ordered by their newest revision.
 */
export function groupRevisionsByNote(
	revisions: RevisionRecord[],
	notes: Map<string, RevisionNoteMeta>,
	folders: Map<string, RevisionFolderMeta>,
	policy: Pick<TrashPolicy, 'revisionsEnabled' | 'revisionTtlDays'>,
): RevisionGroup[] {
	const byNote = new Map<string, RevisionRecord[]>();
	for (const revision of revisions) {
		const list = byNote.get(revision.noteId) ?? [];
		list.push(revision);
		byNote.set(revision.noteId, list);
	}

	const groups: RevisionGroup[] = [];
	for (const [noteId, list] of byNote) {
		list.sort((a, b) => b.updatedTime - a.updatedTime);

		const note = notes.get(noteId);
		const folder = note ? folders.get(note.parentId) : undefined;
		const folderTitle = folder
			? (folder.deleted ? `${folder.title}（已删除）` : folder.title)
			: '（笔记本已删除）';

		groups.push({
			noteId,
			noteTitle: note?.title || '（已删除笔记）',
			noteDeleted: !!note?.deleted,
			folderTitle,
			revisions: list.map(revision => ({
				id: revision.id,
				updatedTime: revision.updatedTime,
				expiresAt: policy.revisionsEnabled
					? revision.updatedTime + policy.revisionTtlDays * DAY_MS
					: 0,
			})),
		});
	}

	groups.sort((a, b) => (b.revisions[0]?.updatedTime ?? 0) - (a.revisions[0]?.updatedTime ?? 0));
	return groups;
}
