import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { SearchHit, ViewState } from '../types';
import { pageRequestFor, useStore } from '../lib/store';
import { onPinch, readPdfBytes } from '../lib/tauri';
import { getPageText, loadPdf, readingMode, type PdfDoc } from '../lib/pdfjs';
import { PageView } from './PageView';
import { SearchBar } from './SearchBar';
import { DefinitionPopup } from './DefinitionPopup';
import { Overlay, clampInWindow } from './Overlay';
import { convertToMarkdown } from '../pdf2md/converter';
import { findHits } from '../viewer/search';
import { setActivePdf } from '../lib/pdfRegistry';
import {
  anchorAt, buildLayout, currentPageAt, fitWidthZoom, pagesInRows, rowRange,
  scrollForAnchor, scrollForPage, wheelZoom, type Anchor, type Size,
} from '../viewer/layout';
import { RenderQueue } from '../viewer/renderQueue';
import { viewer } from '../viewer/controller';

const PAD_X = 20;

interface Windows { render: [number, number]; keep: [number, number]; current: number }
interface Bubble { text: string; x: number; y: number }

const idle = (fn: () => void, timeout = 400): (() => void) => {
  const ric = (window as any).requestIdleCallback as undefined | ((cb: () => void, o?: object) => number);
  if (ric) {
    const id = ric(fn, { timeout });
    return () => (window as any).cancelIdleCallback?.(id);
  }
  const id = window.setTimeout(fn, 50);
  return () => window.clearTimeout(id);
};

export const Viewer: React.FC<{ fileId: string }> = ({ fileId }) => {
  const file = useStore((s) => s.files.find((f) => f.id === fileId));
  // only a request aimed at this document (a stale one for another tab is ignored)
  const pageRequest = useStore((s) => pageRequestFor(s, fileId));
  const searchOpen = useStore((s) => s.searchOpen);
  const readMode = useStore((s) => s.readMode);
  const updateFile = useStore((s) => s.updateFile);
  const notify = useStore((s) => s.notify);

  const scrollRef = useRef<HTMLDivElement>(null);
  const destroyRef = useRef<(() => Promise<void>) | null>(null);
  const pageTextsRef = useRef<Map<number, string>>(new Map());
  const passwordRef = useRef<string | undefined>(undefined);
  const scrollRaf = useRef<number | null>(null);
  const anchorRef = useRef<Anchor | null>(null);
  const initialScrolled = useRef(false);
  const currentRef = useRef(file?.page || 1);
  /** Latest reading position (kept current on scroll; written to the tab on a throttle and on unmount). */
  const viewRef = useRef<ViewState | null>(null);
  const viewTimer = useRef<number | null>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);

  const [pdf, setPdf] = useState<PdfDoc | null>(null);
  const [baseSizes, setBaseSizes] = useState<{ def: Size; map: Map<number, Size> } | null>(null);
  const [viewport, setViewport] = useState({ w: 0, h: 0 });
  const [win, setWin] = useState<Windows>({ render: [0, -1], keep: [0, -1], current: file?.page || 1 });
  const [firstPainted, setFirstPainted] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordInput, setPasswordInput] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);
  const [popup, setPopup] = useState<{ word: string; x: number; y: number } | null>(null);
  const [bubble, setBubble] = useState<Bubble | null>(null);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [hitIndex, setHitIndex] = useState(0);
  const [searching, setSearching] = useState(false);

  const queue = useMemo(() => new RenderQueue(2), [pdf]);
  const rotation = file?.rotation ?? 0;
  const viewMode = file?.viewMode ?? 'single';
  const fitWidth = file?.fitWidth ?? false;
  const mode = readingMode(file?.darkMode ?? 1);

  // ---------- load ----------
  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    const previous = destroyRef.current;
    destroyRef.current = null;
    setPdf(null);
    setBaseSizes(null);
    pageTextsRef.current = new Map();
    initialScrolled.current = false;
    setFirstPainted(false);
    setFileError(null);
    setPasswordError(null);
    (async () => {
      try {
        if (previous) await previous();
        const bytes = await readPdfBytes(file.path);
        if (cancelled) return;
        const loaded = await loadPdf(bytes, passwordRef.current);
        const first = await loaded.pdf.getPage(1);
        const vp = first.getViewport({ scale: 1 });
        if (cancelled) { await loaded.destroy(); return; }
        destroyRef.current = loaded.destroy;
        setBaseSizes({ def: { width: vp.width, height: vp.height }, map: new Map() });
        setPdf(loaded.pdf);
        setActivePdf(file.id, loaded.pdf);
        const labels = await loaded.pdf.getPageLabels().catch(() => null);
        updateFile(file.id, { totalPages: loaded.pdf.numPages, pageLabels: labels && labels.some((l, i) => l !== String(i + 1)) ? labels : null });
      } catch (err: any) {
        if (cancelled) return;
        if (err?.name === 'PdfPasswordError') setPasswordError(err.message || 'This PDF is password protected.');
        else {
          setFileError(err?.message || 'Could not open this PDF.');
          updateFile(file.id, { textState: 'failed' });
        }
      }
    })();
    return () => { cancelled = true; };
  }, [file?.id, file?.path, reloadToken, updateFile]);

  useEffect(() => () => {
    setActivePdf(null, null);
    destroyRef.current?.();
  }, []);

  // pages whose size differs from page 1 (background, after first paint)
  useEffect(() => {
    if (!pdf || !firstPainted || !baseSizes) return;
    let cancelled = false;
    const def = baseSizes.def;
    (async () => {
      const diffs = new Map<number, Size>();
      for (let n = 2; n <= pdf.numPages; n++) {
        if (cancelled) return;
        try {
          const vp = (await pdf.getPage(n)).getViewport({ scale: 1 });
          if (Math.abs(vp.width - def.width) > 0.5 || Math.abs(vp.height - def.height) > 0.5) diffs.set(n, { width: vp.width, height: vp.height });
        } catch { /* keep the estimate */ }
        if (n % 40 === 0) await new Promise((r) => setTimeout(r, 0));
      }
      if (!cancelled && diffs.size) setBaseSizes((prev) => (prev ? { def: prev.def, map: diffs } : prev));
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdf, firstPainted]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => setViewport((p) => (p.w === el.clientWidth && p.h === el.clientHeight ? p : { w: el.clientWidth, h: el.clientHeight }));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ---------- zoom + layout ----------
  const zoom = useMemo(() => {
    if (fitWidth && baseSizes && viewport.w) {
      const base = rotation % 180 ? baseSizes.def.height : baseSizes.def.width;
      return fitWidthZoom(base, viewport.w - PAD_X * 2, viewMode === 'double');
    }
    return file?.zoom ?? 1;
  }, [fitWidth, baseSizes, viewport.w, rotation, viewMode, file?.zoom]);

  useEffect(() => {
    if (file && fitWidth && Math.abs(zoom - file.zoom) > 0.004) updateFile(file.id, { zoom });
  }, [zoom, fitWidth, file?.id, file?.zoom, updateFile]);

  const layout = useMemo(() => {
    if (!pdf || !baseSizes) return null;
    const turned = rotation % 180 !== 0;
    const sizeOf = (n: number): Size => {
      const b = baseSizes.map.get(n) ?? baseSizes.def;
      return { width: Math.floor((turned ? b.height : b.width) * zoom), height: Math.floor((turned ? b.width : b.height) * zoom) };
    };
    return { ...buildLayout(pdf.numPages, sizeOf, viewMode), sizeOf };
  }, [pdf, baseSizes, zoom, rotation, viewMode]);

  const updateWindows = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !layout) return;
    const top = el.scrollTop;
    const h = el.clientHeight || 600;
    const render = rowRange(layout, top, h, h * 0.75);
    const keep = rowRange(layout, top, h, h * 2.5);
    const current = currentPageAt(layout, top, h);
    anchorRef.current = anchorAt(layout, top);
    currentRef.current = current;
    setWin((p) => (p.render[0] === render[0] && p.render[1] === render[1] && p.keep[0] === keep[0] && p.keep[1] === keep[1] && p.current === current ? p : { render, keep, current }));
  }, [layout]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !layout) return;
    if (!initialScrolled.current) {
      initialScrolled.current = true;
      const saved = useStore.getState().files.find((f) => f.id === fileId)?.view;
      if (saved) {
        el.scrollTop = scrollForAnchor(layout, saved);
        el.scrollLeft = saved.x * el.scrollWidth;
      } else {
        el.scrollTop = scrollForPage(layout, file?.page || 1);
      }
    } else if (anchorRef.current) el.scrollTop = scrollForAnchor(layout, anchorRef.current);
    updateWindows();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout]);

  useEffect(() => { updateWindows(); }, [viewport.h, updateWindows]);

  useEffect(() => {
    if (!pdf || firstPainted) return;
    const el = scrollRef.current;
    if (!el) return;
    const check = () => { if (el.querySelector('[data-page-wrapper][data-rendered="true"]')) setFirstPainted(true); };
    const mo = new MutationObserver(check);
    mo.observe(el, { subtree: true, attributes: true, attributeFilter: ['data-rendered'] });
    const fallback = window.setTimeout(() => setFirstPainted(true), 4000);
    return () => { mo.disconnect(); window.clearTimeout(fallback); };
  }, [pdf, firstPainted]);

  useEffect(() => {
    if (!file || file.page === win.current) return;
    const t = window.setTimeout(() => updateFile(file.id, { page: win.current }), 150);
    return () => window.clearTimeout(t);
  }, [win.current, file?.id, file?.page, updateFile]);

  // ---------- text for the AI + Markdown export (idle, after first paint) ----------
  const fileIdSafe = file?.id;
  const hasMarkdown = file?.markdown != null;
  useEffect(() => {
    if (hasMarkdown) return; // already converted: a tab switch must not redo it
    if (!pdf || !fileIdSafe || !firstPainted) return;
    let cancelled = false;
    const cancelIdle = idle(async () => {
      try {
        const result = await convertToMarkdown(pdf, {});
        if (cancelled) return;
        const pageMarkdown: Record<number, string> = {};
        result.pages.forEach((p) => { pageMarkdown[p.page] = p.markdown; });
        // under 20 non-space characters: a scanned or image-only PDF, which is a result, not a reading in progress
        const chars = result.fullMarkdown.replace(/\s/g, '').length;
        updateFile(fileIdSafe, { markdown: result.fullMarkdown, pageMarkdown, textState: chars < 20 ? 'empty' : 'ready' });
      } catch (err) {
        console.warn('markdown conversion failed', err);
        if (!cancelled) updateFile(fileIdSafe, { textState: 'failed' });
      }
    }, 1500);
    return () => { cancelled = true; cancelIdle(); };
  }, [pdf, fileIdSafe, firstPainted, hasMarkdown, updateFile]);

  // until whole-document text exists, give the AI and the definitions the pages being read
  useEffect(() => {
    if (!pdf || !firstPainted || hasMarkdown || !fileIdSafe) return;
    let cancelled = false;
    (async () => {
      const pages: Record<number, string> = {};
      for (const n of [win.current - 1, win.current, win.current + 1]) {
        if (n < 1 || n > pdf.numPages) continue;
        try { pages[n] = await getPageText(pdf, n); } catch { /* skip */ }
      }
      const cur = useStore.getState().files.find((f) => f.id === fileIdSafe);
      if (!cancelled && cur && cur.markdown == null) updateFile(fileIdSafe, { pageMarkdown: { ...cur.pageMarkdown, ...pages } });
    })();
    return () => { cancelled = true; };
  }, [pdf, firstPainted, hasMarkdown, win.current, fileIdSafe, updateFile]);

  // ---------- navigation ----------
  const gotoPage = useCallback((page: number, smooth = true) => {
    const el = scrollRef.current;
    if (!el || !layout) return;
    const target = Math.max(1, Math.min(pdf?.numPages ?? 1, page));
    const top = scrollForPage(layout, target);
    const near = Math.abs(top - el.scrollTop) < el.clientHeight * 1.5;
    el.scrollTo({ top, behavior: smooth && near ? 'smooth' : 'auto' });
    currentRef.current = target;
  }, [layout, pdf?.numPages]);

  useEffect(() => {
    if (!pageRequest || !layout) return;
    initialScrolled.current = true;
    gotoPage(pageRequest.page);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageRequest?.nonce, !!layout]);

  // Ctrl + wheel zooms
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const cur = useStore.getState().files.find((f) => f.id === fileId);
      if (!cur) return;
      const next = wheelZoom(cur.zoom, e.deltaY);
      updateFile(fileId, { zoom: next, fitWidth: false });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [fileId, updateFile]);

  // Pinch zooms the page (Linux only; on other platforms the native gesture is
  // left alone). The Rust side suppresses WebKit's whole-frame pinch zoom and
  // re-emits the gesture here as `ratio` (1.0 = no change). Updates are batched
  // on requestAnimationFrame so a rapid gesture doesn't trigger a re-render on
  // every event (which would lag, especially with supersampling in dark/sepia).
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    let pendingZoom: number | null = null;
    let rafId: number | null = null;
    const applyPending = () => {
      if (pendingZoom !== null) {
        updateFile(fileId, { zoom: pendingZoom, fitWidth: false });
        pendingZoom = null;
      }
      rafId = null;
    };
    onPinch((ratio) => {
      if (Math.abs(ratio - 1) < 0.005) return; // ignore noise
      const cur = useStore.getState().files.find((f) => f.id === fileId);
      if (!cur) return;
      const next = Math.min(4, Math.max(0.4, Math.round(cur.zoom * ratio * 100) / 100));
      if (Math.abs(next - cur.zoom) < 0.004) return;
      pendingZoom = next;
      if (!rafId) {
        rafId = requestAnimationFrame(applyPending);
      }
    }).then((u) => { if (disposed) u(); else unlisten = u; });
    return () => {
      disposed = true;
      unlisten?.();
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [fileId, updateFile]);

  // ---------- search ----------
  useEffect(() => { if (!searchOpen) { setQuery(''); setHits([]); } }, [searchOpen]);
  useEffect(() => {
    if (!query.trim()) { setHits([]); setHitIndex(0); setSearching(false); return; }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(async () => {
      if (pdf) {
        for (let n = 1; n <= pdf.numPages; n++) {
          if (cancelled) return;
          if (!pageTextsRef.current.has(n)) {
            try { pageTextsRef.current.set(n, await getPageText(pdf, n)); } catch { pageTextsRef.current.set(n, ''); }
          }
        }
      }
      const pages = [...pageTextsRef.current.entries()].map(([page, text]) => ({ page, text })).sort((a, b) => a.page - b.page);
      const found = findHits(pages, query);
      if (cancelled) return;
      setHits(found);
      setHitIndex(0);
      setSearching(false);
      if (found.length) useStore.getState().requestPage(found[0].page, true);
    }, 200);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [query, pdf]);

  const jumpHit = useCallback((index: number) => {
    if (!hits.length) return;
    const i = ((index % hits.length) + hits.length) % hits.length;
    setHitIndex(i);
    gotoPage(hits[i].page);
  }, [hits, gotoPage]);

  // publish the controller for commands / keys
  useEffect(() => {
    viewer.gotoPage = gotoPage;
    viewer.scrollBy = (px) => scrollRef.current?.scrollBy({ top: px });
    viewer.screen = () => scrollRef.current?.clientHeight ?? 600;
    viewer.currentPage = () => currentRef.current;
    viewer.numPages = () => pdf?.numPages ?? 0;
    viewer.searchNext = () => jumpHit(hitIndex + 1);
    viewer.searchPrev = () => jumpHit(hitIndex - 1);
  }, [gotoPage, pdf, jumpHit, hitIndex]);

  // ---------- click a word: its meaning; select text: a small bubble ----------
  // the selection bubble sits above the selection; pulled inside the window once its size is known
  useLayoutEffect(() => {
    const el = bubbleRef.current;
    if (el && bubble) clampInWindow(el, bubble.x - 110, bubble.y - 46);
  }, [bubble]);

  const onWord = useCallback((word: string, x: number, y: number) => { setBubble(null); setPopup({ word, x, y }); }, []);
  const onSelectText = useCallback((text: string, x: number, y: number) => { setPopup(null); setBubble({ text, x, y }); }, []);

  /** Reads the current position into viewRef (no store write). */
  const recordView = useCallback(() => {
    const el = scrollRef.current;
    const a = anchorRef.current;
    if (!el || !a) return;
    viewRef.current = { page: a.page, frac: a.frac, x: el.scrollWidth ? el.scrollLeft / el.scrollWidth : 0 };
  }, []);

  /** Writes the recorded position to this tab, if it changed. */
  const commitView = useCallback(() => {
    const v = viewRef.current;
    if (!v) return;
    const st = useStore.getState();
    const open = st.files.find((f) => f.id === fileId);
    if (!open) {
      // the tab was closed just before this viewer unmounted: keep its snapshot's place current for Ctrl+Shift+T
      if (st.closed.some((c) => c.id === fileId)) {
        useStore.setState({ closed: st.closed.map((c) => (c.id === fileId ? { ...c, view: v } : c)) });
      }
      return;
    }
    const saved = open.view;
    if (saved && saved.page === v.page && Math.abs(saved.frac - v.frac) < 0.001 && Math.abs(saved.x - v.x) < 0.001) return;
    st.updateFile(fileId, { view: v });
  }, [fileId]);

  const onScroll = () => {
    if (scrollRaf.current != null) return;
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = null;
      updateWindows();
      recordView();
      // throttled: at most one tab write every 300 ms while scrolling
      if (viewTimer.current == null) {
        viewTimer.current = window.setTimeout(() => {
          viewTimer.current = null;
          commitView();
        }, 300);
      }
    });
    if (bubble) setBubble(null);
  };

  // leaving the tab (switch, close, quit of this viewer): save the exact place
  useEffect(() => () => {
    if (viewTimer.current != null) window.clearTimeout(viewTimer.current);
    viewTimer.current = null;
    commitView();
  }, [commitView]);

  const activeQuery = searchOpen ? query : '';
  const activeHit = hits[hitIndex];
  const renderPages = useMemo(() => (layout ? new Set(pagesInRows(layout, win.render)) : new Set<number>()), [layout, win.render]);
  const keepPages = useMemo(() => (layout ? new Set(pagesInRows(layout, win.keep)) : new Set<number>()), [layout, win.keep]);

  if (!file) return null;
  const contentWidth = layout ? Math.max(viewport.w, layout.maxWidth + PAD_X * 2) : 0;

  return (
    <div className="relative flex-1 flex flex-col overflow-hidden min-w-0 viewer-well" data-testid="viewer">
      {searchOpen && (
        <SearchBar hits={hits} index={hitIndex} query={query} searching={searching} onChange={setQuery}
          onNext={() => jumpHit(hitIndex + 1)} onPrev={() => jumpHit(hitIndex - 1)} onSelect={jumpHit}
          onClose={() => useStore.getState().set({ searchOpen: false })} />
      )}

      <div ref={scrollRef} className="flex-1 overflow-auto relative outline-none" onScroll={onScroll} tabIndex={-1} data-testid="viewer-scroll">
        {!pdf && !fileError && !passwordError && (
          <div className="h-full flex items-center justify-center retro-dim font-pixel text-lg blink-slow">LOADING…</div>
        )}
        {passwordError && (
          <div className="h-full flex items-center justify-center">
            <form className="retro-panel w-[360px]" onSubmit={(e) => { e.preventDefault(); passwordRef.current = passwordInput; setPasswordError(null); setReloadToken((t) => t + 1); }}>
              <div className="retro-titlebar">LOCKED</div>
              <div className="p-4">
                <div className="text-xs retro-dim mb-3">{passwordError}</div>
                <input type="password" autoFocus className="retro-input mb-3" value={passwordInput} onChange={(e) => setPasswordInput(e.target.value)} placeholder="PDF password" data-testid="pdf-password" />
                <button type="submit" className="retro-btn retro-btn-accent w-full">Unlock</button>
              </div>
            </form>
          </div>
        )}
        {fileError && (
          <div className="h-full flex items-center justify-center">
            <div className="retro-panel w-[420px]"><div className="retro-titlebar">ERROR</div><div className="p-4 text-xs break-words">{fileError}</div></div>
          </div>
        )}
        {pdf && layout && (
          <div className="relative" style={{ height: layout.totalHeight, width: contentWidth }}>
            {layout.rows.map((row, i) => (
              <div key={row[0]} className="absolute left-0 right-0 flex justify-center items-start gap-4" style={{ top: layout.rowTop[i], height: layout.rowHeight[i] }}>
                {row.map((n) => {
                  const size = layout.sizeOf(n);
                  const keep = keepPages.has(n);
                  const render = renderPages.has(n);
                  return (
                    <PageView key={n} pdf={pdf} pageNumber={n} width={size.width} height={size.height} zoom={zoom}
                      rotation={rotation} mode={mode} render={render} keep={keep || render}
                      priority={render ? Math.abs(n - win.current) : 0} queue={queue}
                      searchQuery={keep ? activeQuery : ''} activeHitLocal={keep && activeHit && activeHit.page === n ? activeHit.localIndex : null}
                      onWord={onWord} onSelectText={onSelectText} />
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>

      {bubble && !readMode && (
        <Overlay>
          <div ref={bubbleRef} className="fixed z-50" style={{ left: bubble.x - 110, top: bubble.y - 46 }}>
            <div className="retro-bubble ui-chrome" data-testid="selection-bubble">
              <button className="retro-btn" onClick={() => { const w = bubble.text.match(/[A-Za-z][A-Za-z'-]*/)?.[0]; if (w) setPopup({ word: w, x: bubble.x, y: bubble.y }); setBubble(null); }}>Define</button>
              <button className="retro-btn" onClick={() => { useStore.getState().askAbout(`Explain this passage:\n\n"${bubble.text}"`); setBubble(null); }}>Ask</button>
              <button className="retro-btn" onClick={() => { void navigator.clipboard?.writeText(bubble.text); notify('Copied', 'info'); setBubble(null); }}>Copy</button>
            </div>
          </div>
        </Overlay>
      )}

      {popup && <DefinitionPopup word={popup.word} x={popup.x} y={popup.y} onClose={() => setPopup(null)} />}
    </div>
  );
};
