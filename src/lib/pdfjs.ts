import {
  getDocument, GlobalWorkerOptions, OPS, TextLayer, Util,
  type PDFDocumentProxy, type PDFPageProxy, type PageViewport,
} from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.mjs?url';
import { applyReadingMode, DARK, SEPIA, supersampleFactor } from '../viewer/readingModes';
import { canvasStaging } from './canvasStaging';

GlobalWorkerOptions.workerSrc = workerUrl;

export type PdfDoc = PDFDocumentProxy;

export interface LoadedPdf {
  pdf: PdfDoc;
  destroy: () => Promise<void>;
}

export class PdfPasswordError extends Error {
  constructor(message = 'This PDF is password protected.') {
    super(message);
    this.name = 'PdfPasswordError';
  }
}

export async function loadPdf(data: Uint8Array, password?: string): Promise<LoadedPdf> {
  // `data` must be a fresh copy: PDF.js may transfer/detach the buffer.
  const copy = new Uint8Array(data);
  const task = getDocument({
    data: copy,
    password,
    useSystemFonts: true,
    disableFontFace: false,
    // No WebAssembly decoders: compiling wasm needs a CSP allowance (wasm-unsafe-eval) that the
    // strict script-src 'self' does not grant. pdf.js then loads its JS fallback decoders
    // (JBIG2, OpenJPEG) from wasmUrl; public/pdfjs-wasm/ holds them. Without wasmUrl, scanned
    // pages with those images render blank.
    useWasm: false,
    wasmUrl: '/pdfjs-wasm/',
  });
  try {
    const pdf = await task.promise;
    return {
      pdf,
      destroy: async () => {
        try { await task.destroy(); } catch { /* ignore */ }
      },
    };
  } catch (err: any) {
    try { await task.destroy(); } catch { /* ignore */ }
    if (err?.name === 'PasswordException') {
      throw new PdfPasswordError(err.message || undefined);
    }
    throw new Error(err?.message || 'Could not parse this PDF. The file may be corrupt.');
  }
}

/** CSS dimensions of a page at the given zoom. */
export async function pageSize(
  pdf: PdfDoc, pageNumber: number, zoom: number, rotation = 0,
): Promise<{ width: number; height: number }> {
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale: zoom, rotation });
  return { width: viewport.width, height: viewport.height };
}

export type ReadingMode = 'light' | 'dark' | 'sepia';

/** File darkMode number (0 off, 1 dark, 2 sepia) -> reading mode. */
export function readingMode(darkMode: number): ReadingMode {
  if (darkMode === 1) return 'dark';
  if (darkMode === 2) return 'sepia';
  return 'light';
}

export interface RenderOptions {
  zoom: number;
  rotation?: number;
  mode?: ReadingMode;
  /** Device pixel ratio cap; defaults to window.devicePixelRatio (max 2). */
  dpr?: number;
  /** Sharper dark/sepia text (supersampling + grayscale antialiasing). Default true. */
  sharp?: boolean;
}

export interface RenderToken {
  cancelled: boolean;
  task?: { cancel: () => void } | null;
}

export function cancelToken(token: RenderToken): void {
  token.cancelled = true;
  try { token.task?.cancel(); } catch { /* already finished */ }
}

/** Release a canvas backing store immediately instead of waiting for GC. */
export function freeCanvas(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Render a page into a NEW off-screen canvas (device resolution, CSS size =
 * page size x zoom) with the reading mode already applied. The caller swaps
 * it into the DOM, so the reader never sees a blank or un-inverted frame.
 * Returns null when cancelled.
 */
export async function renderPageCanvas(
  pdf: PdfDoc,
  pageNumber: number,
  { zoom, rotation = 0, mode = 'light', dpr, sharp = true }: RenderOptions,
  token: RenderToken,
): Promise<HTMLCanvasElement | null> {
  const page = await pdf.getPage(pageNumber);
  if (token.cancelled) return null;
  const baseRatio = Math.min(dpr ?? (window.devicePixelRatio || 1), 2);
  // Dark/sepia modes render at up to 2x (supersampling): CSS downscaling then produces
  // crisp text edges and naturally averages out LCD subpixel chromatic fringes. Capped
  // by supersampleFactor so a zoomed-in page can't allocate hundreds of MB.
  // Light mode keeps the native DPR for speed — fringes are invisible on white.
  const base = page.getViewport({ scale: zoom * baseRatio, rotation });
  const ratio = mode !== 'light' && sharp ? baseRatio * supersampleFactor(base.width * base.height) : baseRatio;
  const viewport = page.getViewport({ scale: zoom * ratio, rotation });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  // Park the canvas in the document while it paints: WebKitGTK only honours
  // `-webkit-font-smoothing` (which suppresses the LCD fringes on the flipped
  // glyphs PDF.js draws) for canvases that are attached at paint time. See
  // canvasStaging.ts. Detached again before the bitmap is handed back.
  if (sharp) canvasStaging().appendChild(canvas);
  try {
    const transform = mode !== 'light';
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: transform });
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    try {
      const task = page.render({ canvas, viewport });
      token.task = task;
      await task.promise;
    } catch (err: any) {
      freeCanvas(canvas);
      if (err?.name === 'RenderingCancelledException' || token.cancelled) return null;
      throw err;
    } finally {
      token.task = null;
    }
    if (token.cancelled) { freeCanvas(canvas); return null; }

    if (transform) {
      let regions: ImageRegion[] = [];
      try { regions = await getImageRegions(pdf, pageNumber, viewport); } catch { regions = []; }
      if (token.cancelled) { freeCanvas(canvas); return null; }
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      applyReadingMode(img.data, canvas.width, canvas.height, 
        mode === 'dark' ? DARK : SEPIA, regions);
      ctx.putImageData(img, 0, 0);
    }
    return canvas;
  } finally {
    canvas.remove();
  }
}

export interface ImageRegion { x: number; y: number; width: number; height: number }

const IMAGE_OPS = new Set<number>([
  OPS.paintImageXObject,
  OPS.paintInlineImageXObject,
  OPS.paintImageMaskXObject,
  OPS.paintImageXObjectRepeat,
  OPS.paintImageMaskXObjectRepeat,
].filter((v) => typeof v === 'number'));

const FORM_BEGIN = (OPS as any).paintFormXObjectBegin;
const FORM_END = (OPS as any).paintFormXObjectEnd;

function mul(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

const imageCtmCache = new WeakMap<PdfDoc, Map<number, Promise<number[][]>>>();

/** Image placement matrices (PDF space) for a page; computed once per page. */
function imageMatrices(pdf: PdfDoc, pageNumber: number): Promise<number[][]> {
  let perDoc = imageCtmCache.get(pdf);
  if (!perDoc) { perDoc = new Map(); imageCtmCache.set(pdf, perDoc); }
  let pending = perDoc.get(pageNumber);
  if (!pending) {
    const map = perDoc;
    pending = collectImageMatrices(pdf, pageNumber);
    map.set(pageNumber, pending);
    pending.catch(() => map.delete(pageNumber));
  }
  return pending;
}

async function collectImageMatrices(pdf: PdfDoc, pageNumber: number): Promise<number[][]> {
  const page = await pdf.getPage(pageNumber);
  const opList = await page.getOperatorList();
  const fn = opList.fnArray as number[];
  const args = opList.argsArray as any[];
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack: number[][] = [];
  const out: number[][] = [];
  for (let i = 0; i < fn.length; i++) {
    const op = fn[i];
    const a = args[i];
    if (op === OPS.save) {
      stack.push(ctm.slice());
    } else if (op === OPS.restore) {
      ctm = stack.pop() ?? ctm;
    } else if (op === OPS.transform) {
      ctm = mul(ctm, a as number[]);
    } else if (FORM_BEGIN !== undefined && op === FORM_BEGIN) {
      stack.push(ctm.slice());
      if (Array.isArray(a) && a.length >= 6) ctm = mul(ctm, a as number[]);
    } else if (FORM_END !== undefined && op === FORM_END) {
      ctm = stack.pop() ?? ctm;
    } else if (IMAGE_OPS.has(op)) {
      out.push(ctm.slice());
    }
  }
  return out;
}

/**
 * Bounding boxes of painted images, in device pixels for `viewport`.
 * The operator-list CTM is composed with the PDF.js viewport transform, which
 * handles scaling, rotation and the y-axis flip.
 */
export async function getImageRegions(
  pdf: PdfDoc,
  pageNumber: number,
  viewport: PageViewport,
): Promise<ImageRegion[]> {
  const matrices = await imageMatrices(pdf, pageNumber);
  const regions: ImageRegion[] = [];
  const apply = (m: number[], x: number, y: number) => [
    m[0] * x + m[2] * y + m[4],
    m[1] * x + m[3] * y + m[5],
  ];
  for (const ctm of matrices) {
    const combined = Util.transform(viewport.transform, ctm);
    const pts = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => apply(combined, x, y));
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const x0 = Math.max(0, Math.floor(Math.min(...xs)));
    const y0 = Math.max(0, Math.floor(Math.min(...ys)));
    const x1 = Math.min(viewport.width, Math.ceil(Math.max(...xs)));
    const y1 = Math.min(viewport.height, Math.ceil(Math.max(...ys)));
    if (x1 - x0 > 3 && y1 - y0 > 3) regions.push({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
  }
  return regions;
}

/** Build the selectable text layer for a page. */
const pendingTextLayers = new WeakMap<HTMLElement, Promise<void>>();

export async function renderTextLayer(
  page: PDFPageProxy,
  container: HTMLElement,
  viewport: PageViewport,
): Promise<void> {
  const previous = pendingTextLayers.get(container);
  if (previous) { try { await previous; } catch { /* ignore */ } }
  const run = (async () => {
    container.innerHTML = '';
    container.style.setProperty('--total-scale-factor', String(viewport.scale));
    const textContent = await page.getTextContent();
    const layer = new TextLayer({ textContentSource: textContent, container, viewport });
    await layer.render();
    // As in pdf.js's viewer: while a drag-selection is in progress the
    // end-of-content box covers the page, so crossing blank space between
    // lines does not make the selection jump to the whole page.
    const end = document.createElement('div');
    end.className = 'endOfContent';
    container.append(end);
    if (!container.dataset.selectHooks) {
      container.dataset.selectHooks = '1';
      container.addEventListener('mousedown', () => {
        container.classList.add('selecting');
        const up = () => { container.classList.remove('selecting'); document.removeEventListener('mouseup', up); };
        document.addEventListener('mouseup', up);
      });
    }
  })();
  pendingTextLayers.set(container, run);
  try { await run; } finally {
    if (pendingTextLayers.get(container) === run) pendingTextLayers.delete(container);
  }
}

export async function getPageText(pdf: PdfDoc, pageNumber: number): Promise<string> {
  const page = await pdf.getPage(pageNumber);
  const tc = await page.getTextContent();
  return tc.items
    .map((it: any) => (typeof it.str === 'string' ? it.str : ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function getTextContent(pdf: PdfDoc, pageNumber: number) {
  const page = await pdf.getPage(pageNumber);
  return page.getTextContent();
}

export interface OutlineItem {
  title: string;
  page: number | null;
  children: OutlineItem[];
}

export async function getOutline(pdf: PdfDoc): Promise<OutlineItem[]> {
  const raw = await pdf.getOutline();
  if (!raw) return [];
  const resolvePage = async (dest: any): Promise<number | null> => {
    try {
      const explicit = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
      if (!Array.isArray(explicit) || !explicit.length) return null;
      const index = await pdf.getPageIndex(explicit[0]);
      return index + 1;
    } catch {
      return null;
    }
  };
  const walk = async (items: any[]): Promise<OutlineItem[]> => {
    const out: OutlineItem[] = [];
    for (const item of items) {
      out.push({
        title: String(item.title ?? '').trim() || '(untitled)',
        page: await resolvePage(item.dest),
        children: item.items?.length ? await walk(item.items) : [],
      });
    }
    return out;
  };
  return walk(raw);
}

/** Render a small page thumbnail. */
export async function renderThumbnail(
  pdf: PdfDoc,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  targetWidth = 130,
): Promise<void> {
  const page = await pdf.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const scale = targetWidth / base.width;
  const viewport = page.getViewport({ scale });
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, viewport }).promise;
}

export type { PDFDocumentProxy, PDFPageProxy, PageViewport };
