import { describe, expect, it } from 'vitest';
import {
  applyReadingMode, DARK, isDocumentLike, MAX_SUPERSAMPLED_PIXELS, regionStats, SEPIA,
  supersampleFactor, transformPixels,
} from '../src/viewer/readingModes';

function px(...rgb: number[][]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgb.length * 4);
  rgb.forEach(([r, g, b], i) => out.set([r, g, b, 255], i * 4));
  return out;
}

function fill(w: number, h: number, f: (x: number, y: number) => number[]): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set([...f(x, y), 255], (y * w + x) * 4);
  return d;
}

describe('reading modes', () => {
  it('dark maps white paper to the soft dark page and black ink to off-white (not #000/#fff)', () => {
    const d = px([255, 255, 255], [0, 0, 0]);
    transformPixels(d, DARK);
    expect([...d.slice(0, 3)]).toEqual(DARK.paper);
    expect([...d.slice(4, 7)]).toEqual(DARK.ink);
  });

  it('dark keeps hue: a dark blue heading becomes a light blue, not orange', () => {
    const d = px([0, 0, 128]);
    transformPixels(d, DARK);
    const [r, g, b] = d;
    expect(b).toBeGreaterThan(r + 40);
    expect(b).toBeGreaterThan(150);
  });

  it('sepia maps paper and ink to warm tones without inverting', () => {
    const d = px([255, 255, 255], [0, 0, 0]);
    transformPixels(d, SEPIA);
    expect([...d.slice(0, 3)]).toEqual(SEPIA.paper);
    expect([...d.slice(4, 7)]).toEqual(SEPIA.ink);
  });

  it('classifies a scanned page as document-like and a photo as not', () => {
    const scan = fill(100, 100, (x, y) => ((x * 7 + y * 3) % 23 === 0 ? [30, 30, 30] : [238, 236, 230]));
    expect(isDocumentLike(regionStats(scan, 100, { x: 0, y: 0, width: 100, height: 100 }))).toBe(true);
    const photo = fill(100, 100, (x, y) => [40 + x, 90 + y, 200 - x]);
    expect(isDocumentLike(regionStats(photo, 100, { x: 0, y: 0, width: 100, height: 100 }))).toBe(false);
  });

  it('inverts a full-page scan in dark mode but keeps a photo region untouched', () => {
    const w = 100; const h = 100;
    // Left half: scan-like (bright grey paper). Right half: a saturated photo.
    const d = fill(w, h, (x, y) => (x < 50 ? (y % 10 < 2 && x > 5 ? [30, 30, 30] : [235, 235, 232]) : [200, 60 + y, 30]));
    const original = new Uint8ClampedArray(d);
    const kept = applyReadingMode(d, w, h, DARK, [
      { x: 0, y: 0, width: 50, height: 100 },
      { x: 50, y: 0, width: 50, height: 100 },
    ]);
    expect(kept).toHaveLength(1);
    // scan half became dark (a paper pixel)
    expect(d[(5 * w + 20) * 4]).toBeLessThan(60);
    // photo half is byte-identical
    const i = (10 * w + 70) * 4;
    expect([...d.slice(i, i + 3)]).toEqual([...original.slice(i, i + 3)]);
  });
});

describe('scan clean-up', () => {
  it('grey noisy scan paper becomes the same dark page colour as vector pages', () => {
    const w = 80; const h = 80;
    const d = fill(w, h, (x, y) => ((x + y) % 17 === 0 ? [40, 40, 40] : [222 + ((x * y) % 9), 222, 220]));
    applyReadingMode(d, w, h, DARK, [{ x: 0, y: 0, width: w, height: h }]);
    // a paper pixel lands within a few levels of the dark palette's paper colour
    const i = (1 * w + 2) * 4;
    expect(Math.abs(d[i] - DARK.paper[0])).toBeLessThan(12);
  });
});

describe('phone-camera scans (warm paper, shading, highlighter)', () => {
  // 200x260 "page": yellowed paper (240,225,190), darker towards the corners,
  // black text lines, and a yellow highlighter stripe.
  const w = 200; const h = 260;
  const phoneScan = () => fill(w, h, (x, y) => {
    const dx = (x - w / 2) / (w / 2); const dy = (y - h / 2) / (h / 2);
    const shade = 1 - 0.22 * (dx * dx + dy * dy) / 2;
    const isText = y % 14 < 4 && x > 20 && x < 180 && (x * 7 + y) % 9 !== 0;
    const highlighter = y > 100 && y < 112 && x > 30 && x < 150;
    let c = [240, 225, 190];
    if (highlighter) c = [250, 240, 90];
    if (isText) c = [45, 40, 35];
    return c.map((v) => Math.round(v * shade));
  });

  it('is recognised as a document, not a photo', () => {
    const d = phoneScan();
    expect(isDocumentLike(regionStats(d, w, { x: 0, y: 0, width: w, height: h }))).toBe(true);
  });

  it('becomes a dark, neutral page in dark mode (paper tint removed)', () => {
    const d = phoneScan();
    applyReadingMode(d, w, h, DARK, [{ x: 0, y: 0, width: w, height: h }]);
    const i = (130 * w + 100) * 4 + 0; // centre, on paper between lines (y=130 -> 130%14=4: paper)
    const [r, g, b] = [d[i], d[i + 1], d[i + 2]];
    expect(r + g + b).toBeLessThan(3 * 60);
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(14);
  });

  it('a colourful photo is still kept', () => {
    const photo = fill(120, 120, (x, y) => [30 + x, 120 + (y % 60), 200 - x]);
    expect(isDocumentLike(regionStats(photo, 120, { x: 0, y: 0, width: 120, height: 120 }))).toBe(false);
    const sky = fill(120, 120, (x, y) => [120 + y, 170 + (y >> 1), 235]); // bright blue sky
    expect(isDocumentLike(regionStats(sky, 120, { x: 0, y: 0, width: 120, height: 120 }))).toBe(false);
  });
});

describe('dark/sepia supersampling budget', () => {
  // A US Letter page is 612 x 792 pt; canvas pixels = (612 * scale) * (792 * scale).
  const letter = (scale: number) => 612 * scale * 792 * scale;

  it('renders a normal page at the full 2x', () => {
    expect(supersampleFactor(letter(2))).toBe(2); // 100% zoom on a HiDPI screen
  });

  it('caps a zoomed-in page so its canvas stays within the pixel budget', () => {
    const base = letter(4 * 2); // 400% zoom on a HiDPI screen
    const f = supersampleFactor(base);
    expect(f).toBe(1); // already over budget: no supersampling (uncapped would be ~500 MB)
    const mid = letter(1.5 * 2); // 150% zoom on a HiDPI screen
    expect(mid * supersampleFactor(mid) ** 2).toBeLessThanOrEqual(MAX_SUPERSAMPLED_PIXELS + 1);
    expect(supersampleFactor(mid)).toBeGreaterThan(1);
  });

  it('ignores empty or invalid sizes', () => {
    expect(supersampleFactor(0)).toBe(1);
    expect(supersampleFactor(NaN)).toBe(1);
  });
});
