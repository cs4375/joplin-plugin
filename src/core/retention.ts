export const DAY_MS = 24 * 60 * 60 * 1000;

/** Exact purge time for a trashed item (Joplin deletes items older than `ttlDays`). */
export function purgeTime(deletedTime: number, ttlDays: number, now = Date.now()): number | null {
	if (!deletedTime || deletedTime <= 0) return null;
	return deletedTime + Math.max(0, ttlDays) * DAY_MS;
}

export function isExpired(purgeAt: number | null, now = Date.now()): boolean {
	return purgeAt !== null && purgeAt <= now;
}

/** Whole days left, rounded up (0 means "today"). Negative values are clamped to 0. */
export function daysLeft(purgeAt: number | null, now = Date.now()): number {
	if (purgeAt === null) return 0;
	return Math.max(0, Math.ceil((purgeAt - now) / DAY_MS));
}

export function formatDateTime(timestamp: number): string {
	if (!timestamp) return '—';
	const date = new Date(timestamp);
	const pad = (value: number): string => String(value).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
	const units = ['B', 'KB', 'MB', 'GB', 'TB'];
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
