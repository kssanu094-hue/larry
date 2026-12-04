/**
 * Reading-mode colour transforms, applied to rendered page pixels.
 *
 * Dark: a hue-preserving lightness inversion (white paper becomes dark grey,
 * black ink becomes warm off-white, a blue heading stays blue but light),
 * mapped onto a soft palette instead of pure #000 / #fff. Maximum contrast
 * causes halation and eye strain over hours of reading.
 *
 * Sepia: the same mapping without inversion, onto warm paper / brown ink.
 *
 * Embedded photos are kept as they are. A region painted by an image operator
 * is only kept when its pixels look like a photo. Bright, low-chroma regions
 * (scanned pages, line diagrams on white) are transformed like text, so
 * scanned documents get a dark mode too.
 */

export type RGB = [number, number, number];

export interface Palette { paper: RGB; ink: RGB; invert: boolean }

/** Dark page and text colours (contrast about 11.5:1, not 21:1). */
/** Dark/sepia pages render at up to 2x resolution (supersampling) to remove WebKit's LCD
 *  colour fringes, but never past this many pixels per page canvas (~64 MB RGBA). */
export const MAX_SUPERSAMPLED_PIXELS = 16_000_000;

/** Extra render scale (1 to 2) for a dark/sepia page whose normal canvas has `basePixels`. */
export function supersampleFactor(basePixels: number): number {
  if (!(basePixels > 0)) return 1;
  return Math.max(1, Math.min(2, Math.sqrt(MAX_SUPERSAMPLED_PIXELS / basePixels)));
}

export const DARK: Palette = { paper: [27, 22, 34], ink: [230, 223, 242], invert: true };
export const SEPIA: Palette = { paper: [244, 236, 216], ink: [60, 47, 32], invert: false };

/** Page background colour for placeholders, so unrendered pages never flash white. */
export const PAGE_BG = {
  light: '#ffffff',
  dark: `rgb(${DARK.paper.join(',')})`,
  sepia: `rgb(${SEPIA.paper.join(',')})`,
};

export interface Region { x: number; y: number; width: number; height: number }

function luts(p: Palette): [Uint8ClampedArray, Uint8ClampedArray, Uint8ClampedArray] {
  const out: Uint8ClampedArray[] = [];
  for (let c = 0; c < 3; c++) {
    const lut = new Uint8ClampedArray(256);
    // Build curve: paper colour (255) stays paper, 0 maps to ink, midtones are
    // stretched to improve contrast on edge pixels. gamma > 1 pushes anti-aliased
    // edge pixels further away from the paper colour, preserving stroke definition
    // on dark backgrounds where faint pixels would otherwise wash out.
    const paperC = p.paper[c];
    const inkC = p.ink[c];
    for (let v = 0; v < 256; v++) {
      const t = v / 255; // 0 = ink, 1 = paper (v = 255 is paper)
      const gamma = 1.5; // >1 pushes edge pixels toward ink, away from paper
      const boosted = Math.pow(t, gamma);
      lut[v] = inkC + (paperC - inkC) * boosted;
    }
    out.push(lut);
  }
  return out as [Uint8ClampedArray, Uint8ClampedArray, Uint8ClampedArray];
}

const lutCache = new Map<Palette, ReturnType<typeof luts>>();

/**
 * Transform RGBA pixels in place. For dark palettes each pixel's HSL lightness
 * is inverted while hue and saturation are kept: c' = c + (255 - max - min).
 */
export function transformPixels(data: Uint8ClampedArray, palette: Palette): void {
  let tables = lutCache.get(palette);
  if (!tables) { tables = luts(palette); lutCache.set(palette, tables); }
  const [lr, lg, lb] = tables;
  const invert = palette.invert;
  for (let i = 0; i < data.length; i += 4) {
    let r = data[i];
    let g = data[i + 1];
    let b = data[i + 2];
    if (invert) {
      const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
      const d = 255 - mx - mn;
      r += d; g += d; b += d;
      // In the inverted domain 255 is ink-coloured light text; map 0 -> paper.
      data[i] = lr[255 - r];
      data[i + 1] = lg[255 - g];
      data[i + 2] = lb[255 - b];
    } else {
      data[i] = lr[r];
      data[i + 1] = lg[g];
      data[i + 2] = lb[b];
    }
  }
}

export interface RegionStats {
  meanLum: number;
  meanChroma: number;
  /** Median chroma (0..1): robust to highlighter marks and coloured headings. */
  medianChroma: number;
  samples: number;
  /** Paper level: 80th percentile luminance (0..255). */
  paper: number;
  /** Ink level: 3rd percentile luminance (0..255). */
  ink: number;
  /** Per-channel paper colour (80th percentile of R, G, B), for white balance. */
  paperRGB: RGB;
  /** Share of samples within 0.18 luminance of the paper level. */
  nearPaper: number;
}

function percentile(hist: Uint32Array, n: number, q: number): number {
  let acc = 0;
  const target = n * q;
  for (let v = 0; v < hist.length; v++) { acc += hist[v]; if (acc >= target) return v; }
  return hist.length - 1;
}

/** Sampled luminance / chroma statistics of a region of an RGBA buffer. */
export function regionStats(data: Uint8ClampedArray, width: number, r: Region): RegionStats {
  const stepX = Math.max(1, Math.floor(r.width / 80));
  const stepY = Math.max(1, Math.floor(r.height / 80));
  let lum = 0;
  let chroma = 0;
  let n = 0;
  const hist = new Uint32Array(256);
  const chromaHist = new Uint32Array(256);
  const hr = new Uint32Array(256);
  const hg = new Uint32Array(256);
  const hb = new Uint32Array(256);
  for (let y = r.y; y < r.y + r.height; y += stepY) {
    for (let x = r.x; x < r.x + r.width; x += stepX) {
      const i = (y * width + x) * 4;
      const R = data[i]; const G = data[i + 1]; const B = data[i + 2];
      const l = 0.299 * R + 0.587 * G + 0.114 * B;
      const c = Math.max(R, G, B) - Math.min(R, G, B);
      lum += l;
      chroma += c;
      hist[l | 0]++;
      chromaHist[c]++;
      hr[R]++; hg[G]++; hb[B]++;
      n++;
    }
  }
  const paper = percentile(hist, n, 0.8);
  let near = 0;
  for (let v = Math.max(0, paper - 46); v <= Math.min(255, paper + 46); v++) near += hist[v];
  return {
    meanLum: n ? lum / n / 255 : 0,
    meanChroma: n ? chroma / n / 255 : 0,
    medianChroma: n ? percentile(chromaHist, n, 0.5) / 255 : 0,
    samples: n,
    paper,
    ink: percentile(hist, n, 0.03),
    paperRGB: [percentile(hr, n, 0.8), percentile(hg, n, 0.8), percentile(hb, n, 0.8)],
    nearPaper: n ? near / n : 0,
  };
}

/**
 * A painted image is "document-like" (a scan, a phone photo of a page, line art
 * on white) when it has bright paper that most of the area sits close to, and
 * the paper is not strongly coloured (yellowed paper is fine: median chroma up
 * to ~0.27), and there is ink on it. Those are transformed with the page. Anything else is kept as a
 * photo/illustration.
 */
export function isDocumentLike(s: RegionStats): boolean {
  // ...and it carries ink: dark marks well below the paper level (a bright,
  // fairly uniform photo such as a sky has none).
  return s.paper > 0.6 * 255 && s.medianChroma < 0.27 && s.nearPaper > 0.45 && s.paper - s.ink > 80;
}

/**
 * Apply a reading palette to a full RGBA page buffer, keeping photo regions.
 * Returns the regions that were kept (for diagnostics/tests).
 */
export function applyReadingMode(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  palette: Palette,
  imageRegions: Region[],
): Region[] {
  const keep: Region[] = [];
  for (const raw of imageRegions) {
    const r = clampRegion(raw, width, height);
    if (!r) continue;
    const stats = regionStats(data, width, r);
    if (!isDocumentLike(stats)) keep.push(r);
    else stretchLevels(data, width, r, stats.ink, stats.paperRGB);
  }
  const saved = keep.map((r) => copyRegion(data, width, r));
  transformPixels(data, palette);
  keep.forEach((r, i) => pasteRegion(data, width, r, saved[i]));
  return keep;
}

function clampRegion(r: Region, width: number, height: number): Region | null {
  const x = Math.max(0, Math.floor(r.x));
  const y = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(width, Math.ceil(r.x + r.width));
  const y1 = Math.min(height, Math.ceil(r.y + r.height));
  if (x1 - x < 4 || y1 - y < 4) return null;
  return { x, y, width: x1 - x, height: y1 - y };
}

function copyRegion(data: Uint8ClampedArray, width: number, r: Region): Uint8ClampedArray {
  const out = new Uint8ClampedArray(r.width * r.height * 4);
  for (let row = 0; row < r.height; row++) {
    const start = ((r.y + row) * width + r.x) * 4;
    out.set(data.subarray(start, start + r.width * 4), row * r.width * 4);
  }
  return out;
}

function pasteRegion(data: Uint8ClampedArray, width: number, r: Region, src: Uint8ClampedArray): void {
  for (let row = 0; row < r.height; row++) {
    const start = ((r.y + row) * width + r.x) * 4;
    data.set(src.subarray(row * r.width * 4, (row + 1) * r.width * 4), start);
  }
}

/**
 * Auto-levels + white balance for scans: each channel's paper level becomes
 * 255 (yellowed or grey paper turns clean white), faded ink becomes black, so
 * the palette mapping gives an even, neutral page colour.
 */
export function stretchLevels(data: Uint8ClampedArray, width: number, r: Region, ink: number, paper: RGB): void {
  const luts: Uint8ClampedArray[] = paper.map((p) => {
    const lo = Math.min(ink, 120);
    const hi = Math.max(p - 6, lo + 40);
    const lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) lut[v] = ((v - lo) * 255) / (hi - lo);
    return lut;
  });
  const [lr, lg, lb] = luts;
  for (let y = r.y; y < r.y + r.height; y++) {
    let i = (y * width + r.x) * 4;
    const end = i + r.width * 4;
    for (; i < end; i += 4) {
      data[i] = lr[data[i]];
      data[i + 1] = lg[data[i + 1]];
      data[i + 2] = lb[data[i + 2]];
    }
  }
}
