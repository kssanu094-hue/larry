import { describe, expect, it } from 'vitest';
import {
  anchorAt, buildLayout, currentPageAt, fitWidthZoom, pagesInRows, rowAt, rowRange,
  scrollForAnchor, scrollForPage, wheelZoom,
} from '../src/viewer/layout';

const A4 = { width: 595, height: 842 };

describe('viewer layout', () => {
  it('stacks pages with padding and gaps and knows every offset without the DOM', () => {
    const l = buildLayout(424, () => A4, 'single', 20, 14);
    expect(l.rows).toHaveLength(424);
    expect(l.rowTop[0]).toBe(20);
    expect(l.rowTop[1]).toBe(20 + 842 + 14);
    expect(l.totalHeight).toBe(20 + 424 * 842 + 423 * 14 + 20);
    expect(scrollForPage(l, 300)).toBe(l.rowTop[299] - 10);
  });

  it('pairs pages in two-page view and uses the taller page for the row', () => {
    const l = buildLayout(5, (n) => (n === 2 ? { width: 595, height: 900 } : A4), 'double');
    expect(l.rows).toEqual([[1, 2], [3, 4], [5]]);
    expect(l.rowHeight[0]).toBe(900);
    expect(l.pageRow.get(4)).toBe(1);
  });

  it('finds rows by offset with binary search, including gaps', () => {
    const l = buildLayout(10, () => A4, 'single', 20, 14);
    expect(rowAt(l, 0)).toBe(0);
    expect(rowAt(l, l.rowTop[5] + 5)).toBe(5);
    expect(rowAt(l, l.rowTop[5] + 842 + 2)).toBe(5); // top half of the gap
    expect(rowAt(l, 1e9)).toBe(9);
  });

  it('render window covers the viewport plus margin only', () => {
    const l = buildLayout(424, () => A4, 'single', 20, 14);
    const top = l.rowTop[200];
    const [first, last] = rowRange(l, top, 700, 500);
    expect(first).toBeLessThanOrEqual(200);
    expect(first).toBeGreaterThanOrEqual(199);
    expect(last - first).toBeLessThanOrEqual(3);
    expect(pagesInRows(l, [first, last])).toContain(201);
  });

  it('current page is the one crossing the reading line', () => {
    const l = buildLayout(20, () => A4, 'single', 20, 14);
    expect(currentPageAt(l, 0, 700)).toBe(1);
    expect(currentPageAt(l, l.rowTop[9], 700)).toBe(10);
  });

  it('anchors keep the reading position across a zoom change', () => {
    const before = buildLayout(100, () => A4, 'single');
    const scrollTop = before.rowTop[41] + 0.25 * 842;
    const anchor = anchorAt(before, scrollTop);
    expect(anchor.page).toBe(42);
    expect(anchor.frac).toBeCloseTo(0.25, 2);
    const after = buildLayout(100, () => ({ width: 595 * 1.5, height: 842 * 1.5 }), 'single');
    const restored = scrollForAnchor(after, anchor);
    expect(anchorAt(after, restored).page).toBe(42);
    expect(restored).toBeCloseTo(after.rowTop[41] + 0.25 * 842 * 1.5, 0);
  });

  it('fit width zoom fills the available width, clamped to a comfortable maximum', () => {
    expect(fitWidthZoom(595, 958)).toBeCloseTo(1.61, 2);
    expect(fitWidthZoom(595, 3000)).toBe(1.75);
    expect(fitWidthZoom(595, 100)).toBe(0.5);
    expect(fitWidthZoom(595, 1500, true)).toBeCloseTo(1500 / (595 * 2 + 16), 2);
  });
});

describe('Ctrl+wheel / touchpad pinch zoom', () => {
  it('a mouse-wheel notch still zooms 10% in or out', () => {
    expect(wheelZoom(1, -100)).toBe(1.1);
    expect(wheelZoom(1, 100)).toBeCloseTo(1 / 1.1, 3);
  });

  it('a touchpad pinch (many small deltas) zooms smoothly instead of 10% per event', () => {
    let z = 1;
    for (let i = 0; i < 20; i++) z = wheelZoom(z, -2); // fingers spread a little
    expect(z).toBeGreaterThan(1.03);
    expect(z).toBeLessThan(1.05); // old code: 1.1^20 = 6.7x, clamped to 4
  });

  it('a single huge delta counts as one notch, and zoom stays within 40%–400%', () => {
    expect(wheelZoom(1, -5000)).toBe(1.1);
    expect(wheelZoom(3.9, -100)).toBe(4);
    expect(wheelZoom(0.41, 100)).toBe(0.4);
  });
});
