// Text appearance: the font the user picked, and the zoom of the whole panel in percent (Settings.zoom; 0 means
// automatic).

export const ZOOM_STEPS = [70, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300];

/** Text size aimed for on a high-resolution screen without display scaling. */
const HIGH_RES_FONT_PX = 19.5;

/**
 * The automatic zoom. IDE fonts are about 13px, which is tiny on a 4K screen at 100% display scale, so the panel is
 * enlarged there. A larger IDE font or display scaling already makes text bigger, so then it is enlarged less or not
 * at all.
 */
export function autoZoom(screenLongEdge: number, pixelRatio: number, fontPx: number): number {
  if (screenLongEdge < 3200 || pixelRatio >= 1.25 || !(fontPx > 0)) return 100;
  return Math.min(200, Math.max(100, Math.round((HIGH_RES_FONT_PX / fontPx) * 10) * 10));
}

/** The next zoom step above (dir 1) or below (dir -1) `current`. */
export function stepZoom(current: number, dir: 1 | -1): number {
  const next = dir > 0 ? ZOOM_STEPS.find(z => z > current) : [...ZOOM_STEPS].reverse().find(z => z < current);
  return next ?? current;
}

/** A usable font size in px from a stored setting; 0 (the IDE's size) if it isn't one. */
export function validFontSize(px: unknown): number {
  return typeof px === 'number' && px >= 8 && px <= 72 ? px : 0;
}

/** CSS font-family for the user's font (one name, or several separated by commas), falling back to the IDE's font. */
export function fontFamilyCss(family: unknown): string {
  if (typeof family !== 'string') return '';
  const names = family.split(',').map(n => n.replace(/["'\\;{}]/g, '').trim()).filter(Boolean);
  const generic = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[a-z-]+)$/;
  return names.length ? [...names.map(n => (generic.test(n) ? n : `"${n}"`)), 'var(--ct-font)'].join(', ') : '';
}

/** A usable zoom from a stored setting; 0 (automatic) if it isn't one. */
export function validZoom(z: unknown): number {
  return typeof z === 'number' && z >= ZOOM_STEPS[0] && z <= ZOOM_STEPS[ZOOM_STEPS.length - 1] ? z : 0;
}
