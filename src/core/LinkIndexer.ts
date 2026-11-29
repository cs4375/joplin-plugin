import { JoplinAdapter, NoteRecord } from '../adapter/JoplinAdapter';
import { LinkIndex } from './LinkIndex';
import { parseNoteLinks } from './LinkParser';
import { MentionMatcher } from './MentionMatcher';
import { buildMentionMatcher } from './MentionMatcherFactory';
import { findMentions } from './MentionScanner';
import { Logger } from '../logger';

export interface MentionOptions {
	enabled: boolean;
	minTitleLength: number;
	aliases: Record<string, string[]>;
}

export interface FullBuildResult {
	index: LinkIndex;
	indexed: number;
	skipped: number;
	matcher: MentionMatcher | null;
}

const MAX_PAGES = 10000;

/**
 * Reads notes from the data API and fills a LinkIndex.
 *
 * Indexing is sequential by design: it is a background job that must not
 * compete with synchronisation or the UI for the database.
 *
 * Mentions need the titles of *all* notes before any body can be scanned, so a
 * full build is done in two passes: metadata first (build the matcher), then
 * bodies (links + mentions).
 */
export class LinkIndexer {
	constructor(private adapter: JoplinAdapter, private logger: Logger) {}

	async buildFull(options: MentionOptions, onProgress?: (indexed: number) => void): Promise<FullBuildResult> {
		const metas = await this.fetchAll(false);
		const matcher = options.enabled
			? buildMentionMatcher(metas.map(note => ({ id: note.id, title: note.title })), options.aliases, options.minTitleLength)
			: null;

		const index = new LinkIndex();
		let indexed = 0;
		let skipped = 0;

		for (let page = 1; page <= MAX_PAGES; page++) {
			const { items, hasMore } = await this.adapter.notesPage(page, 100, true);

			for (const note of items) {
				if (note.deleted || !note.id) {
					skipped++;
					continue;
				}
				this.addNote(index, note, matcher, options);
				indexed++;
			}

			onProgress?.(indexed);
			if (!hasMore || items.length === 0) break;
		}

		await this.indexTagsAndResources(index);

		this.logger.info(`link index built: ${indexed} notes, ${skipped} skipped, mentions=${matcher ? 'on' : 'off'}`);
		return { index, indexed, skipped, matcher };
	}

	/**
	 * Tags and resources are fetched separately: the data API has no bulk
	 * "note <-> tag" endpoint, so tags are walked once (tag -> notes) and
	 * resources are listed as a flat catalogue.
	 */
	async indexTagsAndResources(index: LinkIndex): Promise<void> {
		try {
			const tags = await this.adapter.listTags();
			index.setTags(tags);

			for (const tag of tags) {
				const noteIds = await this.adapter.tagNotes(tag.id);
				for (const noteId of noteIds) {
					if (!index.hasNote(noteId)) continue;
					const existing = index.tagIdsOf(noteId);
					existing.add(tag.id);
					index.setNoteTags(noteId, Array.from(existing));
				}
			}
		} catch (error) {
			this.logger.warn('could not index tags', error);
		}

		try {
			index.setResources(await this.adapter.listResources());
		} catch (error) {
			this.logger.warn('could not index resources', error);
		}
	}

	async refreshNoteTags(index: LinkIndex, noteId: string): Promise<void> {
		try {
			index.setNoteTags(noteId, await this.adapter.noteTagIds(noteId));
		} catch (error) {
			this.logger.warn('could not refresh tags for note', noteId, error);
		}
	}

	/** Adds (or replaces) one note in an existing index. */
	addNote(index: LinkIndex, note: NoteRecord, matcher: MentionMatcher | null, options: MentionOptions): void {
		index.setNote(toIndexedNote(note), parseNoteLinks(note.body));
		index.setMentions(
			note.id,
			matcher ? findMentions(note.body, matcher, note.id, options.minTitleLength) : [],
		);
	}

	async fetchNote(noteId: string): Promise<NoteRecord | null> {
		return this.adapter.noteById(noteId);
	}

	private async fetchAll(includeBody: boolean): Promise<NoteRecord[]> {
		const output: NoteRecord[] = [];
		for (let page = 1; page <= MAX_PAGES; page++) {
			const { items, hasMore } = await this.adapter.notesPage(page, 100, includeBody);
			for (const note of items) if (!note.deleted && note.id) output.push(note);
			if (!hasMore || items.length === 0) break;
		}
		return output;
	}
}

export function toIndexedNote(note: NoteRecord) {
	return {
		id: note.id,
		title: note.title,
		parentId: note.parentId,
		updatedTime: note.updatedTime,
	};
}
