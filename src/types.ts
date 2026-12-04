/** Where a document was read: the page at the top of the viewport and how far into it (frac), plus horizontal scroll (x = scrollLeft / scrollWidth). */
export interface ViewState {
  page: number;
  frac: number;
  x: number;
}

export interface AppFile {
  /** Unique per open tab (a UUID). Two paths with identical content get two ids. */
  id: string;
  path: string;
  name: string;
  /** Content hash: used for recents and the per-document memory, never as a tab id. */
  hash: string;
  size: number;
  page: number;
  totalPages: number;
  zoom: number;
  /** Zoom follows the window width (default). */
  fitWidth: boolean;
  /** 0 = light, 1 = dark, 2 = sepia */
  darkMode: number;
  rotation: number;
  viewMode: 'single' | 'double';
  markdown: string | null;
  pageMarkdown: Record<number, string>;
  /** The document's own page labels (i, ii, 1, 2...), when it has them. */
  pageLabels: string[] | null;
  /** Exact reading position, restored when the tab is shown again. */
  view?: ViewState;
  /** Text extraction: pending (or undefined) while it runs, empty when there is almost no text, failed on error. */
  textState?: 'pending' | 'ready' | 'empty' | 'failed';
}

/** One tab as stored in the session (ui-state key "session.tabs"). */
export interface SessionTab {
  path: string;
  /** The page shown; used when `view` is not saved yet (a tab closed right after opening). */
  page?: number;
  view?: ViewState;
  zoom: number;
  fitWidth: boolean;
  darkMode: number;
  rotation: number;
  viewMode: 'single' | 'double';
}

export interface Session {
  tabs: SessionTab[];
  /** Index into `tabs` of the active tab. */
  active: number;
}

export type SidebarTab = 'contents' | 'ask';

export interface Settings {
  accent_color: string;
  panel_font_size: number;
  default_dark_mode: number;
  ai_provider: string;
  ai_base_url: string;
  ai_model: string;
  ai_context_limit: number;
  /** JSON object of key overrides: {"command.id": ["ctrl+j"]} */
  keymap: string;
  /** 'dark' | 'light' | 'system' */
  ui_theme: 'dark' | 'light' | 'system';
  /** Interface scale in [0.8, 1.5] */
  ui_scale: number;
  /** Sharper text in dark/sepia pages (no soft, glassy colour fringes). On by default. */
  sharp_text: boolean;
}

export interface OpenFileResult {
  path: string;
  name: string;
  hash: string;
  size: number;
}

export interface RecentFile {
  id: number;
  path: string;
  name: string;
  hash: string | null;
  last_opened_at: number;
  last_page: number;
  last_zoom: number;
  dark_mode: number;
}

export interface AIMessage {
  role: string;
  content: string;
}

export interface AIChatRequest {
  provider: string;
  base_url: string;
  api_key: string;
  model: string;
  messages: AIMessage[];
  stream: boolean;
}

export interface SearchHit {
  page: number;
  snippet: string;
  /** Index of the match within its page, used to mark the active hit. */
  localIndex: number;
}

/** True on Linux builds. Used for platform-specific UI labels and behavior. */
export const isLinux = () => typeof navigator !== 'undefined' && /Linux/.test(navigator.platform);
