import Store from 'electron-store';
import * as os from 'os';

/**
 * Keeps the last log lines and errors in memory so an error screen can show
 * (and copy) what happened right before something went wrong.
 */

const STORE = new Store();
const MAX_LINES = 150;
const lines: string[] = [];
let installed = false;

const stringify = (value: any): string => {
  if (value instanceof Error)
    return `${value.name}: ${value.message}${value.stack ? `\n${value.stack}` : ''}`;
  if (typeof value === 'string') return value;
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
};

const push = (level: string, parts: any[]) => {
  const text = parts.map(stringify).join(' ');
  lines.push(
    `[${new Date().toLocaleTimeString()}] ${level} ${text.length > 1500 ? `${text.slice(0, 1500)}...` : text}`,
  );
  if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
};

export const logError = (context: string, error?: any) => {
  push('ERROR', error === undefined ? [context] : [`${context}:`, error]);
};

export const logInfo = (message: string) => push('INFO', [message]);

/** copies console output and uncaught errors into the log */
export const installGlobalErrorHandlers = () => {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  (['log', 'warn', 'error'] as const).forEach((level) => {
    // eslint-disable-next-line no-console
    const original = console[level].bind(console);
    // eslint-disable-next-line no-console
    console[level] = (...args: any[]) => {
      try {
        push(level.toUpperCase(), args);
      } catch {
        // never let logging break the app
      }
      original(...args);
    };
  });

  window.addEventListener('error', (event) =>
    logError('Uncaught error', event.error ?? event.message),
  );
  window.addEventListener('unhandledrejection', (event) =>
    logError('Unhandled promise rejection', event.reason),
  );
};

export interface ErrorDetails {
  title: string;
  message: string;
  error?: any;
  context?: Record<string, any>;
}

/** plain-text report: what failed, where, app/OS info and the recent log */
export const buildErrorReport = (details: ErrorDetails): string => {
  let version = '';
  try {
    // eslint-disable-next-line global-require
    version = require('../../package.json').version;
  } catch {
    version = 'unknown';
  }
  const context = {
    source: STORE.get('source_flag'),
    dubbed: STORE.get('dubbed'),
    ...(details.context ?? {}),
  };
  return [
    `=== ${details.title} ===`,
    details.message,
    '',
    details.error !== undefined ? `Error:\n${stringify(details.error)}\n` : '',
    'Context:',
    ...Object.entries(context).map(([k, v]) => `  ${k}: ${stringify(v)}`),
    '',
    `App: Hoshi v${version}  |  OS: ${os.type()} ${os.release()} ${os.arch()}`,
    `Time: ${new Date().toString()}`,
    '',
    `Recent log (last ${Math.min(lines.length, 60)} lines):`,
    ...lines.slice(-60),
  ]
    .filter((l) => l !== null)
    .join('\n');
};

/** rejects if the promise takes longer than ms */
export const withTimeout = <T>(
  promise: Promise<T>,
  ms: number,
  what: string,
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${what} timed out after ${Math.round(ms / 1000)} seconds`)),
      ms,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
