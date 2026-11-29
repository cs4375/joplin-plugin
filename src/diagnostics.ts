import * as fs from 'fs';
import * as path from 'path';
import joplin from 'api';

const MAX_LOG_SIZE = 512 * 1024;

let logPath: string | null = null;
let disabled = false;

/**
 * Appends diagnostics to `<plugin data dir>/notes-explorer.log`.
 *
 * Plugin console output is not forwarded to Joplin's `log.txt`, so this file is
 * the only way to debug what the plugin actually did on a user's machine.
 * It never contains note bodies - only ids, counts and error messages.
 */
export async function initDiagnostics(): Promise<void> {
	try {
		const dataDir = await joplin.plugins.dataDir();
		logPath = path.join(dataDir, 'notes-explorer.log');

		try {
			const stat = fs.statSync(logPath);
			if (stat.size > MAX_LOG_SIZE) fs.truncateSync(logPath, 0);
		} catch {
			// File does not exist yet.
		}

		diag('info', `diagnostics started (pid ${process.pid})`);
	} catch (error) {
		disabled = true;
		console.warn('[NotesExplorer] diagnostics disabled', error);
	}
}

export function getDiagnosticsPath(): string | null {
	return logPath;
}

export function diag(level: string, message: string): void {
	const line = `${new Date().toISOString()} [${level}] ${message}`;
	console.log(`[NotesExplorer] ${line}`);

	if (!logPath || disabled) return;

	try {
		fs.appendFileSync(logPath, `${line}\n`);
	} catch {
		disabled = true;
	}
}
