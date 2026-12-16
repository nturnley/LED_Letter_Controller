import { create } from 'zustand';
import { logActivity } from './activity';

/** Crashes and stray errors, kept so the error screen can show them and the bridge can read them. */
export interface AppError {
  at: string;
  where: string;
  message: string;
  stack?: string;
}

const KEY = 'led-letter-studio:errors';
const MAX = 30;

function load(): AppError[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.slice(-MAX) : [];
  } catch {
    return [];
  }
}

export const useErrors = create<{ list: AppError[]; crashed: AppError | null }>()(() => ({ list: load(), crashed: null }));

export function reportError(where: string, err: unknown, crashed = false): void {
  const e = err instanceof Error ? err : new Error(typeof err === 'string' ? err : JSON.stringify(err));
  const item: AppError = { at: new Date().toISOString(), where, message: e.message.slice(0, 500), stack: e.stack?.split('\n').slice(0, 8).join('\n') };
  logActivity('error', `${crashed ? 'CRASH' : 'error'} in ${where}: ${item.message}`);
  const list = [...useErrors.getState().list, item].slice(-MAX);
  useErrors.setState({ list, crashed: crashed ? item : useErrors.getState().crashed });
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* storage full or blocked: the in-memory list still works */
  }
}

export function clearErrors(): void {
  useErrors.setState({ list: [], crashed: null });
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

let installed = false;
export function installGlobalErrorHandlers(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('error', (ev) => reportError('window', ev.error ?? ev.message));
  window.addEventListener('unhandledrejection', (ev) => reportError('promise', ev.reason));
}
