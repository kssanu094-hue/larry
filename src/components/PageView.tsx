import React, { memo, useEffect, useRef, useState } from 'react';
import {
  cancelToken, freeCanvas, renderPageCanvas, renderTextLayer,
  type PdfDoc, type ReadingMode, type RenderToken,
} from '../lib/pdfjs';
import { applySearchMarks, clearMarks, wordAtPoint } from '../viewer/textMarks';
import { PAGE_BG } from '../viewer/readingModes';
import { useStore } from '../lib/store';
import type { RenderQueue } from '../viewer/renderQueue';

interface Props {
  pdf: PdfDoc;
  pageNumber: number;
  width: number;
  height: number;
  zoom: number;
  rotation: number;
  mode: ReadingMode;
  /** Page is near the viewport: render it. */
  render: boolean;
  /** Page is within the keep window: hold its bitmap. Outside it, free everything. */
  keep: boolean;
  priority: number;
  queue: RenderQueue;
  searchQuery: string;
  activeHitLocal: number | null;
  /** A plain click on a word (no drag). */
  onWord: (word: string, x: number, y: number) => void;
  /** A drag-selection inside this page. */
  onSelectText: (text: string, x: number, y: number) => void;
}

const PageViewInner: React.FC<Props> = ({
  pdf, pageNumber, width, height, zoom, rotation, mode, render, keep, priority, queue,
  searchQuery, activeHitLocal, onWord, onSelectText,
}) => {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const priorityRef = useRef(priority);
  priorityRef.current = priority;

  const sharp = useStore((s) => s.settings?.sharp_text ?? true);
  const wantKey = `${zoom}|${rotation}|${mode}|${sharp}`;
  const textWantKey = `${zoom}|${rotation}`;
  const [canvasKey, setCanvasKey] = useState<string | null>(null);
  const [textKey, setTextKey] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const rendered = canvasKey === wantKey;

  // ---- canvas: render off-screen, then swap in ----
  useEffect(() => {
    if (!render || canvasKey === wantKey) return;
    const token: RenderToken = { cancelled: false };
    let handle: { cancel: () => void } | null = null;
    // A short delay skips pages that only fly past during fast scrolling.
    const timer = window.setTimeout(() => {
      handle = queue.add(priorityRef.current, async () => {
        if (token.cancelled) return;
        try {
          const canvas = await renderPageCanvas(pdf, pageNumber, { zoom, rotation, mode, sharp }, token);
          if (!canvas || token.cancelled) { freeCanvas(canvas); return; }
          canvas.dataset.testid = `page-canvas-${pageNumber}`;
          canvas.className = 'block';
          canvas.style.width = '100%';
          canvas.style.height = '100%';
          const host = hostRef.current;
          if (!host) { freeCanvas(canvas); return; }
          const old = canvasRef.current;
          host.replaceChildren(canvas);
          canvasRef.current = canvas;
          freeCanvas(old);
          setFailed(null);
          setCanvasKey(wantKey);
        } catch (err: any) {
          if (!token.cancelled) setFailed(err?.message || 'Failed to render page');
        }
      });
    }, 25);
    return () => {
      window.clearTimeout(timer);
      handle?.cancel();
      cancelToken(token);
    };
  }, [pdf, pageNumber, zoom, rotation, mode, sharp, render, wantKey, canvasKey, queue]);

  // ---- text layer: built after the canvas, at idle time ----
  useEffect(() => {
    if (!rendered || textKey === textWantKey) return;
    const container = textRef.current;
    if (!container) return;
    let cancelled = false;
    const run = async () => {
      try {
        const page = await pdf.getPage(pageNumber);
        if (cancelled) return;
        await renderTextLayer(page, container, page.getViewport({ scale: zoom, rotation }));
        if (!cancelled) setTextKey(textWantKey);
      } catch { /* text layer is best effort */ }
    };
    const idle = (window as any).requestIdleCallback as undefined | ((cb: () => void, o?: object) => number);
    const id = idle ? idle(() => void run(), { timeout: 250 }) : window.setTimeout(() => void run(), 16);
    return () => {
      cancelled = true;
      const cancelIdle = (window as any).cancelIdleCallback as undefined | ((id: number) => void);
      if (idle && cancelIdle) cancelIdle(id); else window.clearTimeout(id);
    };
  }, [rendered, textKey, textWantKey, pdf, pageNumber, zoom, rotation]);

  // ---- search / word marks: cheap DOM edits, never a re-render ----
  useEffect(() => {
    const container = textRef.current;
    if (!container || textKey == null) return;
    clearMarks(container);
    applySearchMarks(container, searchQuery, activeHitLocal);
  }, [textKey, searchQuery, activeHitLocal]);

  // ---- leaving the keep window: free the bitmap, text layer and page caches ----
  const touchedRef = useRef(false);
  if (render) touchedRef.current = true;
  useEffect(() => {
    if (keep || !touchedRef.current) return;
    touchedRef.current = false;
    const canvas = canvasRef.current;
    if (canvas) {
      canvasRef.current = null;
      hostRef.current?.replaceChildren();
      freeCanvas(canvas);
    }
    if (textRef.current) textRef.current.replaceChildren();
    setCanvasKey(null);
    setTextKey(null);
    pdf.getPage(pageNumber).then((p) => { try { p.cleanup(); } catch { /* render pending */ } }).catch(() => {});
  }, [keep, pdf, pageNumber]);

  useEffect(() => () => {
    freeCanvas(canvasRef.current);
    canvasRef.current = null;
  }, []);

  const down = useRef<{ x: number; y: number } | null>(null);
  const handleMouseDown = (e: React.MouseEvent) => { down.current = { x: e.clientX, y: e.clientY }; };
  const handleMouseUp = (e: React.MouseEvent) => {
    const start = down.current;
    down.current = null;
    if (e.button !== 0) return;
    const sel = window.getSelection();
    const text = sel && !sel.isCollapsed ? sel.toString().trim() : '';
    if (text && wrapperRef.current?.contains(sel!.getRangeAt(0).commonAncestorContainer)) {
      const r = sel!.getRangeAt(0).getBoundingClientRect();
      onSelectText(text, r.left + r.width / 2, r.top);
      return;
    }
    // a click, not a drag: define the word under the pointer
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 4) {
      const word = wordAtPoint(e.clientX, e.clientY, textRef.current);
      if (word) onWord(word, e.clientX, e.clientY);
    }
  };

  const dark = mode === 'dark';
  const hasBitmap = canvasKey != null;

  return (
    <div
      ref={wrapperRef}
      data-testid={`page-${pageNumber}`}
      data-page-wrapper={pageNumber}
      data-rendered={rendered ? 'true' : 'false'}
      className={`page relative flex-shrink-0 ${dark ? 'page-dark' : mode === 'sepia' ? 'page-sepia' : ''}`}
      style={{ width, height, background: PAGE_BG[mode] }}
      onMouseDown={handleMouseDown}
      onMouseUp={handleMouseUp}
    >
      <div ref={hostRef} className="absolute inset-0" />

      <div
        ref={textRef}
        data-testid={`text-layer-${pageNumber}`}
        className="textLayer"
      />

      {!hasBitmap && !failed && (
        <div className={`absolute inset-0 flex items-center justify-center text-xs select-none text-[var(--page-num)]`}>
          {pageNumber}
        </div>
      )}
      {failed && (
        <div className="absolute inset-0 flex items-center justify-center text-xs text-[var(--danger)] bg-surface/90 px-4 text-center">
          {failed}
        </div>
      )}
    </div>
  );
};

export const PageView = memo(PageViewInner);
