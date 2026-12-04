/**
 * Pure layout math for the continuous-scroll viewer.
 *
 * Every page box has an explicit size, so the scroll offset of any page is
 * known without touching the DOM. This is what lets the viewer
 *  - render only the pages near the viewport (virtualisation),
 *  - restore the last-read page before the first paint,
 *  - keep the reading position when zoom, rotation or page sizes change.
 */

export interface Size { width: number; height: number }

export interface Layout {
  /** Page numbers per row (one page per row, or two in two-page view). */
  rows: number[][];
  /** Top offset (px) of each row inside the scroll content. */
  rowTop: number[];
  rowHeight: number[];
  rowWidth: number[];
  /** Total scroll height including padding. */
  totalHeight: number;
  /** Widest row (px), used for the content width when zoomed in. */
  maxWidth: number;
  /** page number -> row index */
  pageRow: Map<number, number>;
  pad: number;
  gap: number;
}

export function buildLayout(
  numPages: number,
  sizeOf: (page: number) => Size,
  mode: 'single' | 'double' = 'single',
  pad = 20,
  gap = 14,
  pageGap = 16,
): Layout {
  const rows: number[][] = [];
  const step = mode === 'double' ? 2 : 1;
  for (let n = 1; n <= numPages; n += step) {
    rows.push(step === 2 && n + 1 <= numPages ? [n, n + 1] : [n]);
  }
  const rowTop: number[] = [];
  const rowHeight: number[] = [];
  const rowWidth: number[] = [];
  const pageRow = new Map<number, number>();
  let y = pad;
  let maxWidth = 0;
  rows.forEach((row, i) => {
    let h = 0;
    let w = 0;
    row.forEach((n, j) => {
      const s = sizeOf(n);
      h = Math.max(h, s.height);
      w += s.width + (j > 0 ? pageGap : 0);
      pageRow.set(n, i);
    });
    rowTop.push(y);
    rowHeight.push(h);
    rowWidth.push(w);
    maxWidth = Math.max(maxWidth, w);
    y += h + (i < rows.length - 1 ? gap : 0);
  });
  return { rows, rowTop, rowHeight, rowWidth, totalHeight: y + pad, maxWidth, pageRow, pad, gap };
}

/** Index of the row containing scroll offset `y` (clamped). */
export function rowAt(layout: Layout, y: number): number {
  const { rowTop, rowHeight } = layout;
  if (!rowTop.length) return 0;
  let lo = 0;
  let hi = rowTop.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (rowTop[mid] <= y) lo = mid;
    else hi = mid - 1;
  }
  // y in the gap below row `lo` counts as row `lo` unless past its bottom by the gap.
  if (lo < rowTop.length - 1 && y > rowTop[lo] + rowHeight[lo] + layout.gap / 2) return lo + 1;
  return lo;
}

/** Inclusive row range intersecting [top - margin, top + height + margin]. */
export function rowRange(layout: Layout, top: number, height: number, margin: number): [number, number] {
  if (!layout.rows.length) return [0, -1];
  const first = rowAt(layout, Math.max(0, top - margin));
  let last = rowAt(layout, top + height + margin);
  last = Math.min(last, layout.rows.length - 1);
  return [first, last];
}

/** Pages in an inclusive row range. */
export function pagesInRows(layout: Layout, [first, last]: [number, number]): number[] {
  const out: number[] = [];
  for (let i = first; i <= last; i++) out.push(...layout.rows[i]);
  return out;
}

/**
 * The page the reader is "on": the row crossing a reading line 30% down the
 * viewport (first page of that row).
 */
export function currentPageAt(layout: Layout, scrollTop: number, viewportHeight: number): number {
  if (!layout.rows.length) return 1;
  const row = rowAt(layout, scrollTop + viewportHeight * 0.3);
  return layout.rows[row][0];
}

export interface Anchor { page: number; frac: number }

/** Reading anchor: which page is at the top of the viewport and how far into it. */
export function anchorAt(layout: Layout, scrollTop: number): Anchor {
  if (!layout.rows.length) return { page: 1, frac: 0 };
  const row = rowAt(layout, scrollTop);
  const h = layout.rowHeight[row] || 1;
  const frac = Math.max(0, Math.min(1, (scrollTop - layout.rowTop[row]) / h));
  return { page: layout.rows[row][0], frac };
}

/** Scroll offset that puts `anchor` back at the top of the viewport. */
export function scrollForAnchor(layout: Layout, anchor: Anchor): number {
  const row = layout.pageRow.get(anchor.page);
  if (row == null) return 0;
  return Math.round(layout.rowTop[row] + anchor.frac * layout.rowHeight[row]);
}

/** Scroll offset that shows page `page` with a small margin above it. */
export function scrollForPage(layout: Layout, page: number): number {
  const row = layout.pageRow.get(page);
  if (row == null) return 0;
  return Math.max(0, layout.rowTop[row] - 10);
}

/** Zoom that fits the widest page row into `availableWidth`, clamped. */
export function fitWidthZoom(baseWidth: number, availableWidth: number, double = false, max = 1.75, min = 0.5): number {
  if (!(baseWidth > 0) || !(availableWidth > 0)) return 1;
  const contentWidth = double ? baseWidth * 2 + 16 : baseWidth;
  const z = availableWidth / contentWidth;
  return Math.round(Math.max(min, Math.min(max, z)) * 1000) / 1000;
}

/** Zoom after one Ctrl+wheel event (a touchpad pinch arrives as many of these). A mouse
 *  notch (deltaY ±100) steps 10%; the small deltas of a pinch give small steps, so the
 *  page follows the fingers instead of jumping 10% per event. */
export function wheelZoom(zoom: number, deltaY: number, min = 0.4, max = 4): number {
  const notch = Math.max(-100, Math.min(100, deltaY)) / 100;
  return Math.min(max, Math.max(min, Math.round(zoom * 1.1 ** -notch * 1000) / 1000));
}
