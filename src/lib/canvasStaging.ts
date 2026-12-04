/**
 * Off-screen parking spot for page canvases while they are being painted.
 *
 * WebKitGTK rasterises PDF.js glyphs (drawn under a flipped Y transform) with
 * LCD subpixel antialiasing. The coloured fringes are almost invisible on
 * white paper, but the dark and sepia palettes shift them into orange/cyan
 * halos that read as a soft, glassy text.
 *
 * `-webkit-font-smoothing: antialiased` turns that off, but WebKit only
 * honours it for a canvas that is attached to the document while it is
 * painted — an inline style on a detached canvas has no effect. Pages are
 * rendered off-screen so the reader never sees a blank frame, so the canvas
 * is attached here (hidden, no layout cost) for the duration of the render
 * and detached again afterwards. The bitmap survives the detach, so the
 * caller can swap it into the page.
 */
let staging: HTMLDivElement | null = null;

export function canvasStaging(): HTMLElement {
  if (!staging || !staging.isConnected) {
    staging = document.createElement('div');
    staging.id = 'canvas-staging';
    staging.setAttribute('aria-hidden', 'true');
    staging.setAttribute('style', 'display: none; -webkit-font-smoothing: antialiased;');
    document.body.appendChild(staging);
  }
  return staging;
}
