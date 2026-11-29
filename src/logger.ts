import { diag } from './diagnostics';

type LogFn = (...args: unknown[]) => void;

export interface Logger {
	debug: LogFn;
	info: LogFn;
	warn: LogFn;
	error: LogFn;
}

function stringify(args: unknown[]): string {
	return args.map(arg => {
		if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
		if (typeof arg === 'string') return arg;
		try {
			return JSON.stringify(arg);
		} catch {
			return String(arg);
		}
	}).join(' ');
}

/**
 * Console + file logger. File output goes through `diagnostics` so it can be
 * inspected without attaching devtools to the plugin sandbox.
 */
export function createLogger(scope = ''): Logger {
	const prefix = scope ? `[${scope}] ` : '';

	const make = (level: string, fn: LogFn): LogFn => (...args: unknown[]) => {
		const message = `${prefix}${stringify(args)}`;
		diag(level, message);
		fn('[NotesExplorer]', level, ...args);
	};

	return {
		debug: make('debug', console.debug),
		info: make('info', console.info),
		warn: make('warn', console.warn),
		error: make('error', console.error),
	};
}
