// The only door to the Rust side. Larry runs inside Tauri; there is no
// browser mock (the real app is what gets tested).
import { invoke } from '@tauri-apps/api/core';
import type { AIChatRequest, OpenFileResult, RecentFile, Settings } from '../types';

export const openFile = (path: string) => invoke<OpenFileResult>('open_file', { path });

export async function readPdfBytes(path: string): Promise<Uint8Array> {
  try {
    const buf = await invoke<ArrayBuffer>('read_pdf_bytes', { path });
    return new Uint8Array(buf);
  } catch {
    // fallback for runtimes without raw IPC responses
    const b64 = await invoke<string>('read_pdf_bytes_b64', { path });
    return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  }
}

/** Save dialog and atomic write both run in Rust; the webview only supplies the name and text. */
export const saveTextFileAs = (suggestedName: string, contents: string) =>
  invoke<string | null>('save_text_as', { suggestedName, contents, filterName: 'Markdown and text', extensions: ['md', 'txt'] });

export async function pickPdf(): Promise<string | null> {
  const { open } = await import('@tauri-apps/plugin-dialog');
  const result = await open({ multiple: false, directory: false, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  return typeof result === 'string' ? result : null;
}

export const initialFile = () => invoke<string | null>('initial_file');
export const revealInExplorer = (path: string) => invoke<void>('reveal_in_explorer', { path });

export async function onOpenFile(cb: (path: string) => void): Promise<() => void> {
  const { listen } = await import('@tauri-apps/api/event');
  return listen<string>('open-file', (event) => cb(event.payload));
}

/** Fired on Linux when the user pinches on a PDF page. `ratio` is the gesture
   scale delta (1.0 = no change). The Rust side suppresses WebKit's native frame
   zoom and re-emits the gesture here so the page zooms instead of the window. */
export const onPinch = async (cb: (ratio: number) => void): Promise<() => void> => {
  const { listen } = await import('@tauri-apps/api/event');
  return listen<number>('pinch', (event) => cb(event.payload));
};

export async function onDragDrop(cb: (paths: string[]) => void): Promise<() => void> {
  const { getCurrentWebview } = await import('@tauri-apps/api/webview');
  return getCurrentWebview().onDragDropEvent((event) => {
    if (event.payload.type === 'drop' && event.payload.paths.length) {
      cb(event.payload.paths.filter((p) => p.toLowerCase().endsWith('.pdf')));
    }
  });
}

export const recentFiles = () => invoke<RecentFile[]>('recent_files');
export const addRecentFile = (path: string, name: string, hash: string, lastPage: number, lastZoom: number, darkMode: number) =>
  invoke<void>('add_recent_file', { path, name, hash, lastPage, lastZoom, darkMode });
export const getSettings = () => invoke<Settings>('get_settings');
export const setSettings = (settings: Settings) => invoke<void>('set_settings', { settings });
export const getRecentPage = (fileHash: string) => invoke<[number, number, number] | null>('get_recent_page', { fileHash });
export const setRecentPage = (path: string, hash: string, lastPage: number, lastZoom: number, darkMode: number) =>
  invoke<void>('set_recent_page', { path, hash, lastPage, lastZoom, darkMode });

/** Whether a key is stored. The key itself never reaches the webview; Rust reads it for each request. */
export const hasCredential = (service: string, username: string) => invoke<boolean>('has_credential', { service, username });
export const setCredential = (service: string, username: string, password: string) => invoke<void>('set_credential', { service, username, password });
export const deleteCredential = (service: string, username: string) => invoke<void>('delete_credential', { service, username });

export const keyringAvailable = () => invoke<boolean>('keyring_available');

export async function aiChatStream(req: AIChatRequest, onToken: (token: string) => void, requestId?: string): Promise<string> {
  const { listen } = await import('@tauri-apps/api/event');
  const id = requestId ?? globalThis.crypto?.randomUUID?.() ?? String(Date.now());
  const unlisten = await listen<string>(`ai://token/${id}`, (event) => onToken(event.payload));
  try {
    return await invoke<string>('ai_chat_stream', { requestId: id, req });
  } finally {
    unlisten();
  }
}

export const aiModels = (provider: string, baseUrl: string, apiKey = '') => invoke<string[]>('ai_models', { provider, baseUrl, apiKey });

/** Stops a streamed answer; Rust closes the connection within about 100 ms. */
export const aiCancel = (requestId: string) => invoke<void>('ai_cancel', { requestId });

/** Full-screen toggle for the real window (the DOM Fullscreen API does not reach WebView2's window). */
export async function toggleFullscreen(): Promise<void> {
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  const w = getCurrentWindow();
  await w.setFullscreen(!(await w.isFullscreen()));
}

/** Small UI state kept in SQLite (key "ui.<key>"): open-tab session, panel layout. */
export const getUiState = (key: string) => invoke<string | null>('get_ui_state', { key });
export const setUiState = (key: string, value: string) => invoke<void>('set_ui_state', { key, value });

/** Read a JSON ui-state value, falling back to `fallback` on any error or bad JSON. */
export async function loadUi<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await getUiState(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch {
    return fallback;
  }
}
