import { ParsedLink } from './LinkParser';
import { ParsedMention } from './MentionScanner';

export interface IndexedNote {
	id: string;
	title: string;
	parentId: string;
	updatedTime: number;
}

/** A link as stored in the reverse index (source note known, target is the map key). */
export interface IndexedLinkRef {
	sourceId: string;
	line: number;
	label: string;
	snippet: string;
	lineText: string;
	hash?: string;
	kind: ParsedLink['kind'];
}

export interface IndexedMentionRef {
	sourceId: string;
	line: number;
	matchedText: string;
	snippet: string;
	lineText: string;
}

export interface TagInfo {
	id: string;
	title: string;
}

export interface ResourceInfo {
	id: string;
	title: string;
}

export interface SerializedIndex {
	schemaVersion: 3;
	builtAt: number;
	notes: IndexedNote[];
	links: Record<string, ParsedLink[]>;
	mentions: Record<string, ParsedMention[]>;
	tags: TagInfo[];
	noteTags: Record<string, string[]>;
	resources: ResourceInfo[];
}

export interface IndexSummary {
	notes: number;
	links: number;
	unresolved: number;
}

/**
 * Bidirectional link index.
 *
 * Forward direction: note id -> links found in its body.
 * Reverse direction: target id -> references pointing at it (including links to
 * ids that are not notes yet, e.g. resources or deleted notes).
 */
export class LinkIndex {
	private notes = new Map<string, IndexedNote>();
	private linksBySource = new Map<string, ParsedLink[]>();
	private incoming = new Map<string, IndexedLinkRef[]>();
	private mentionsBySource = new Map<string, ParsedMention[]>();
	private mentionsByTarget = new Map<string, IndexedMentionRef[]>();
	private tags = new Map<string, TagInfo>();
	private noteTags = new Map<string, Set<string>>();
	private tagNotes = new Map<string, Set<string>>();
	private resources = new Map<string, ResourceInfo>();

	builtAt = 0;

	get size(): number {
		return this.notes.size;
	}

	clear(): void {
		this.notes.clear();
		this.linksBySource.clear();
		this.incoming.clear();
		this.mentionsBySource.clear();
		this.mentionsByTarget.clear();
		this.tags.clear();
		this.noteTags.clear();
		this.tagNotes.clear();
		this.resources.clear();
		this.builtAt = 0;
	}

	hasNote(id: string): boolean {
		return this.notes.has(id);
	}

	getNote(id: string): IndexedNote | undefined {
		return this.notes.get(id);
	}

	noteIds(): IterableIterator<string> {
		return this.notes.keys();
	}

	/**
	 * Adds or replaces a note and recomputes its contribution to the reverse index.
	 * Returns the target ids whose backlinks changed (including the note itself).
	 */
	setNote(note: IndexedNote, links: ParsedLink[]): string[] {
		const affected = new Set<string>();
		const isNewNote = !this.notes.has(note.id);

		for (const old of this.linksBySource.get(note.id) ?? []) {
			this.removeIncoming(old.targetId, note.id);
			affected.add(old.targetId);
		}

		this.notes.set(note.id, note);
		this.linksBySource.set(note.id, links);

		for (const link of links) {
			const refs = this.incoming.get(link.targetId) ?? [];
			refs.push({
				sourceId: note.id,
				line: link.line,
				label: link.label,
				snippet: link.snippet,
				lineText: link.lineText,
				hash: link.hash,
				kind: link.kind,
			});
			this.incoming.set(link.targetId, refs);
			affected.add(link.targetId);
		}

		if (isNewNote) affected.add(note.id);
		this.builtAt = Date.now();
		return Array.from(affected);
	}

	removeNote(id: string): string[] {
		const affected = new Set<string>();

		for (const old of this.linksBySource.get(id) ?? []) {
			this.removeIncoming(old.targetId, id);
			affected.add(old.targetId);
		}

		this.linksBySource.delete(id);
		this.setMentions(id, []);
		this.setNoteTags(id, []);
		this.notes.delete(id);
		// Incoming refs are intentionally kept: they become "unresolved" links,
		// which is what the UI should show after a note is deleted.
		affected.add(id);
		return Array.from(affected);
	}

	/** Replaces the unlinked mentions found in `sourceId`. */
	setMentions(sourceId: string, mentions: ParsedMention[]): void {
		for (const old of this.mentionsBySource.get(sourceId) ?? []) {
			this.removeMentionRef(old.targetId, sourceId);
		}

		if (mentions.length === 0) {
			this.mentionsBySource.delete(sourceId);
			return;
		}

		this.mentionsBySource.set(sourceId, mentions);

		for (const mention of mentions) {
			const refs = this.mentionsByTarget.get(mention.targetId) ?? [];
			refs.push({
				sourceId,
				line: mention.line,
				matchedText: mention.matchedText,
				snippet: mention.snippet,
				lineText: mention.lineText,
			});
			this.mentionsByTarget.set(mention.targetId, refs);
		}
	}

	/** Unlinked mentions of `targetId`, newest source first. */
	getMentions(targetId: string): IndexedMentionRef[] {
		const refs = this.mentionsByTarget.get(targetId);
		if (!refs) return [];

		return refs
			.filter(ref => this.notes.has(ref.sourceId))
			.slice()
			.sort((a, b) => {
				const timeA = this.notes.get(a.sourceId)?.updatedTime ?? 0;
				const timeB = this.notes.get(b.sourceId)?.updatedTime ?? 0;
				if (timeA !== timeB) return timeB - timeA;
				return a.line - b.line;
			});
	}

	setTags(tags: TagInfo[]): void {
		this.tags.clear();
		for (const tag of tags) this.tags.set(tag.id, tag);
	}

	setResources(resources: ResourceInfo[]): void {
		this.resources.clear();
		for (const resource of resources) this.resources.set(resource.id, resource);
	}

	/** Replaces the tag membership of one note. */
	setNoteTags(noteId: string, tagIds: string[]): void {
		for (const oldTagId of this.noteTags.get(noteId) ?? []) {
			const noteIds = this.tagNotes.get(oldTagId);
			if (!noteIds) continue;
			noteIds.delete(noteId);
			if (noteIds.size === 0) this.tagNotes.delete(oldTagId);
		}

		if (tagIds.length === 0) {
			this.noteTags.delete(noteId);
			return;
		}

		const unique = new Set(tagIds.filter(id => this.tags.has(id)));
		if (unique.size === 0) {
			this.noteTags.delete(noteId);
			return;
		}

		this.noteTags.set(noteId, unique);
		for (const tagId of unique) {
			const noteIds = this.tagNotes.get(tagId) ?? new Set<string>();
			noteIds.add(noteId);
			this.tagNotes.set(tagId, noteIds);
		}
	}

	getTag(id: string): TagInfo | undefined {
		return this.tags.get(id);
	}

	getResource(id: string): ResourceInfo | undefined {
		return this.resources.get(id);
	}

	hasResource(id: string): boolean {
		return this.resources.has(id);
	}

	tagIdsOf(noteId: string): Set<string> {
		return new Set(this.noteTags.get(noteId) ?? []);
	}

	noteTagEntries(): IterableIterator<[string, Set<string>]> {
		return this.noteTags.entries();
	}

	tagEntries(): IterableIterator<[string, TagInfo]> {
		return this.tags.entries();
	}

	resourceEntries(): IterableIterator<[string, ResourceInfo]> {
		return this.resources.entries();
	}

	/** References pointing at `targetId`, newest source first. */
	getIncoming(targetId: string): IndexedLinkRef[] {
		const refs = this.incoming.get(targetId);
		if (!refs) return [];

		return refs
			.slice()
			.sort((a, b) => {
				const timeA = this.notes.get(a.sourceId)?.updatedTime ?? 0;
				const timeB = this.notes.get(b.sourceId)?.updatedTime ?? 0;
				if (timeA !== timeB) return timeB - timeA;
				return a.line - b.line;
			});
	}

	getOutgoing(sourceId: string): { link: ParsedLink; target: IndexedNote | undefined }[] {
		return (this.linksBySource.get(sourceId) ?? []).map(link => ({
			link,
			target: this.notes.get(link.targetId),
		}));
	}

	/** Distinct target ids that are referenced but are not notes (resources / deleted notes). */
	getUnresolvedTargets(): string[] {
		const unresolved: string[] = [];
		for (const targetId of this.incoming.keys()) {
			if (!this.notes.has(targetId)) unresolved.push(targetId);
		}
		return unresolved;
	}

	summary(): IndexSummary {
		let links = 0;
		for (const refs of this.linksBySource.values()) links += refs.length;
		return { notes: this.notes.size, links, unresolved: this.getUnresolvedTargets().length };
	}

	toJSON(): SerializedIndex {
		const links: Record<string, ParsedLink[]> = {};
		for (const [sourceId, entries] of this.linksBySource) links[sourceId] = entries;

		const mentions: Record<string, ParsedMention[]> = {};
		for (const [sourceId, entries] of this.mentionsBySource) mentions[sourceId] = entries;

		const noteTags: Record<string, string[]> = {};
		for (const [noteId, tagIds] of this.noteTags) noteTags[noteId] = Array.from(tagIds);

		return {
			schemaVersion: 3,
			builtAt: this.builtAt,
			notes: Array.from(this.notes.values()),
			links,
			mentions,
			tags: Array.from(this.tags.values()),
			noteTags,
			resources: Array.from(this.resources.values()),
		};
	}

	static fromJSON(data: unknown): LinkIndex | null {
		const parsed = data as Partial<SerializedIndex> | null;
		if (!parsed || parsed.schemaVersion !== 3 || !Array.isArray(parsed.notes) || typeof parsed.links !== 'object') return null;

		const index = new LinkIndex();
		const mentionMap = (parsed.mentions ?? {}) as Record<string, ParsedMention[]>;
		const noteTags = (parsed.noteTags ?? {}) as Record<string, string[]>;

		index.setTags(Array.isArray(parsed.tags) ? parsed.tags as TagInfo[] : []);
		index.setResources(Array.isArray(parsed.resources) ? parsed.resources as ResourceInfo[] : []);

		for (const note of parsed.notes as IndexedNote[]) {
			if (!note || typeof note.id !== 'string') return null;
			index.setNote(note, (parsed.links as Record<string, ParsedLink[]>)[note.id] ?? []);
			index.setMentions(note.id, mentionMap[note.id] ?? []);
			index.setNoteTags(note.id, noteTags[note.id] ?? []);
		}
		index.builtAt = typeof parsed.builtAt === 'number' ? parsed.builtAt : 0;
		return index;
	}

	private removeMentionRef(targetId: string, sourceId: string): void {
		const refs = this.mentionsByTarget.get(targetId);
		if (!refs) return;

		const filtered = refs.filter(ref => ref.sourceId !== sourceId);
		if (filtered.length > 0) this.mentionsByTarget.set(targetId, filtered);
		else this.mentionsByTarget.delete(targetId);
	}

	private removeIncoming(targetId: string, sourceId: string): void {
		const refs = this.incoming.get(targetId);
		if (!refs) return;

		const filtered = refs.filter(ref => ref.sourceId !== sourceId);
		if (filtered.length > 0) this.incoming.set(targetId, filtered);
		else this.incoming.delete(targetId);
	}
}
