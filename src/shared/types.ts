/** Types shared by the plugin backend and the panel webview. No Joplin imports here. */

export interface TocSettings {
	maxLevel: number;
	hideEmpty: boolean;
	fallbackScrollToText: boolean;
}

export interface UiState {
	activeFeature: string;
	tocCollapsed: Record<string, string[]>;
	treeExpanded: string[];
	trashCollapsed: string[];
}

export interface AppSettings {
	toc: TocSettings;
	backlinks: BacklinksSettings;
	mentions: MentionsSettings;
	graph: GraphSettings;
	tree: TreeSettings;
	ui: UiState;
}

export interface MentionsSettings {
	enabled: boolean;
	minTitleLength: number;
	aliases: Record<string, string[]>;
}

export interface GraphSettings {
	defaultDepth: number;
	maxNodes: number;
	includeOrphans: boolean;
	includeTags: boolean;
	includeResources: boolean;
}

export interface TreeSettings {
	autoRevealOnOpen: boolean;
}

export interface FolderInfo {
	id: string;
	title: string;
	parentId: string;
}

export interface TreeNote {
	id: string;
	title: string;
	parentId: string;
	isTodo: boolean;
	todoCompleted: boolean;
	updatedTime: number;
}

export interface NotebookTreeState {
	folders: FolderInfo[];
}

export interface TreeNotesPage {
	notes: TreeNote[];
	hasMore: boolean;
	page: number;
}

export interface TreeRevealResult {
	folderId: string;
	ancestors: string[];
}

export interface OutlineHeading {
	level: number;
	text: string;
	rawText: string;
	line: number;
	slug: string;
	deduped: boolean;
	occurrences: number;
}

export interface OutlineState {
	noteId: string | null;
	noteTitle: string;
	inTrash: boolean;
	headings: OutlineHeading[];
	maxLevel: number;
	truncated: boolean;
	encrypted: boolean;
}

export interface FeatureDescriptor {
	id: string;
	title: string;
	icon?: string;
	order: number;
	/** RPC method used to pull a fresh snapshot for this feature. */
	stateMethod: string;
}

export interface BacklinkRef {
	sourceId: string;
	sourceTitle: string;
	sourceFolderPath: string;
	line: number;
	label: string;
	snippet: string;
	lineText: string;
	hash?: string;
	kind: 'markdown' | 'auto' | 'reference';
	updatedTime: number;
}

export interface OutgoingLink {
	targetId: string;
	title: string;
	exists: boolean;
	hash?: string;
	count: number;
}

export interface UnresolvedLink {
	targetId: string;
	label: string;
	count: number;
}

export interface IndexStats {
	notes: number;
	links: number;
	unresolved: number;
	state: 'idle' | 'indexing' | 'ready' | 'error';
	indexed: number;
	lastBuiltAt: number;
	error?: string;
}

export interface MentionRef {
	sourceId: string;
	sourceTitle: string;
	sourceFolderPath: string;
	line: number;
	matchedText: string;
	snippet: string;
	lineText: string;
	updatedTime: number;
}

export type GraphNodeType = 'note' | 'tag' | 'resource';

export interface GraphNode {
	id: string;
	title: string;
	folderId: string;
	degree: number;
	type: GraphNodeType;
}

export interface GraphEdge {
	source: string;
	target: string;
	/** True when both directions exist (A→B and B→A). */
	bidirectional: boolean;
}

export type GraphDirection = 'both' | 'outgoing' | 'incoming';

export interface GraphData {
	nodes: GraphNode[];
	edges: GraphEdge[];
	truncated: boolean;
	totalNodes: number;
}

export interface GraphState {
	depth: number | 'all';
	rootId: string | null;
	includeOrphans: boolean;
	includeTags: boolean;
	includeResources: boolean;
	direction: GraphDirection;
	stats: IndexStats;
	data: GraphData;
}

export interface BacklinksState {
	noteId: string | null;
	noteTitle: string;
	inTrash: boolean;
	noteFolderPath: string;
	backlinks: BacklinkRef[];
	backlinksTruncated: boolean;
	outgoing: OutgoingLink[];
	unresolved: UnresolvedLink[];
	mentions: MentionRef[];
	mentionsTruncated: boolean;
	stats: IndexStats;
}

export interface TrashNote {
	id: string;
	title: string;
	parentId: string;
	folderTitle: string;
	deletedTime: number;
	updatedTime: number;
	purgeAt: number | null;
	expired: boolean;
}

export interface TrashFolder {
	id: string;
	title: string;
	parentId: string;
	/** Human readable path of the parent notebook, or `（根目录）` for a root notebook. */
	parentTitle: string;
	deletedTime: number;
	purgeAt: number | null;
	expired: boolean;
}

export interface TrashPolicy {
	autoDeletionEnabled: boolean;
	ttlDays: number;
	revisionsEnabled: boolean;
	revisionTtlDays: number;
}

export interface RevisionInfo {
	id: string;
	updatedTime: number;
	expiresAt: number;
}

export interface RevisionRecord {
	id: string;
	noteId: string;
	updatedTime: number;
}

export interface RevisionGroup {
	noteId: string;
	noteTitle: string;
	noteDeleted: boolean;
	folderTitle: string;
	/** Newest revision first; index 0 is the `reverseIndex` used by Joplin. */
	revisions: RevisionInfo[];
}

export interface TrashState {
	notes: TrashNote[];
	folders: TrashFolder[];
	policy: TrashPolicy;
	history: RevisionGroup[];
}

export interface SyncCompleteInfo {
	withErrors: boolean;
}

export type SyncChangeKind = 'created' | 'updated' | 'trashed' | 'restored' | 'deleted';
export type SyncEntityType = 'note' | 'folder' | 'tag' | 'resource' | 'revision';

export interface SyncEntityCounts {
	created: number;
	updated: number;
	trashed: number;
	restored: number;
	deleted: number;
}

export type SyncEntityCountsByType = Record<SyncEntityType, SyncEntityCounts>;

export interface SyncItemChange {
	id: string;
	type: SyncEntityType;
	title: string;
	detail: string;
	kind: SyncChangeKind;
	updatedTime: number;
}

export interface SyncSession {
	id: string;
	startedAt: number;
	finishedAt: number;
	durationMs: number;
	withErrors: boolean;
	/** Time of the snapshot used as the baseline; null when no baseline was available. */
	baselineAt: number | null;
	counts: SyncEntityCountsByType;
	changes: SyncItemChange[];
	changesTruncated: boolean;
	/** Entity types that had no usable baseline in this session. */
	baselineMissingTypes: SyncEntityType[];
}

export interface SyncState {
	sessions: SyncSession[];
	runningSince: number | null;
	lastSnapshotAt: number | null;
	limits: {
		maxSessions: number;
		maxChanges: number;
	};
}

export interface ResourceRef {
	id: string;
	title: string;
	line: number;
	snippet: string;
}

export type ResourceRisk = 'used' | 'trash' | 'unused';

export interface ResourceItem {
	id: string;
	title: string;
	mime: string;
	size: number;
	updatedTime: number;
	usedCount: number;
	unused: boolean;
	usedBy: ResourceRef[];
	/** Notes currently in the trash that still reference this resource. */
	trashUsedBy: { id: string; title: string; purgeAt: number | null }[];
	risk: ResourceRisk;
	/** Safe to delete without breaking any note (active or in trash). */
	cleanupSafe: boolean;
	/** Earliest possible auto-cleanup (Joplin only exposes the policy, not the internal last-seen time). */
	earliestCleanupAt: number | null;
	duplicateCount: number;
}

export interface DuplicateItem {
	id: string;
	title: string;
	size: number;
	usedCount: number;
	unused: boolean;
	updatedTime: number;
	usedBy: ResourceRef[];
	trashUsedBy: { id: string; title: string; purgeAt: number | null }[];
	/** Earliest time a referencing trash note will be permanently deleted (null = never). */
	earliestTrashPurgeAt: number | null;
	safeToDelete: boolean;
	reason: string;
}

export interface DuplicateGroup {
	key: string;
	size: number;
	items: DuplicateItem[];
	wasted: number;
	/** Item that should be kept (a referenced copy if possible). */
	keepId: string | null;
	safeDeleteCount: number;
	wastedSafe: number;
}

export interface DuplicateScan {
	groups: DuplicateGroup[];
	scannedAt: number;
	groupCount: number;
	itemCount: number;
	wasted: number;
	skipped: number;
	cancelled?: boolean;
}

export interface TaskProgress {
	taskId: string;
	label: string;
	current: number;
	total: number | null;
	done: boolean;
	error?: string;
	cancelMethod?: string;
}

export interface RelinkNoteChange {
	noteId: string;
	noteTitle: string;
	count: number;
	lines: number[];
	before: string[];
	after: string[];
}

export interface RelinkReport {
	deleteId: string;
	keepId: string;
	deleteTitle: string;
	keepTitle: string;
	notes: RelinkNoteChange[];
	totalLinks: number;
	relinkedNotes: number;
	deleted: boolean;
	failedNotes: number;
	at: number;
}

export interface ResourcesState {
	items: ResourceItem[];
	policy: { orphanTtlDays: number };
	stats: {
		count: number;
		totalSize: number;
		unusedCount: number;
		unusedSize: number;
		duplicateGroups: number;
		duplicateItems: number;
		duplicateWasted: number;
	};
	duplicates: DuplicateScan | null;
	lastRelink: RelinkReport | null;
	truncated: boolean;
}

export interface IndexStatus {
	state: IndexStats['state'];
	indexed: number;
	notes: number;
	links: number;
	unresolved: number;
	lastBuiltAt: number;
	error?: string;
}

export interface BacklinksSettings {
	includeSelf: boolean;
	contextLength: number;
}

export interface IndexSettings {
	persist: boolean;
	autoRebuildOnSync: boolean;
}

export interface BootPayload {
	pluginVersion: string;
	features: FeatureDescriptor[];
	settings: AppSettings;
	ui: UiState;
	states: Record<string, unknown>;
}
