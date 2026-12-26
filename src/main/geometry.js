// Where the overlay window goes. Pure: rectangles in, rectangles out (DIPs, global screen coordinates).

export const WINDOW_WIDTH = 480;
export const WINDOW_MAX_HEIGHT = 760;
export const NOTCH_WINDOW = { width: 640, height: 680 };

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/** The display the user chose, or the primary one while that display is not connected. */
export function pickDisplay(displays, primaryId, wantedId) {
  if (wantedId !== null && wantedId !== undefined) {
    const wanted = displays.find((d) => String(d.id) === String(wantedId));
    if (wanted) return wanted;
  }
  return displays.find((d) => d.id === primaryId) ?? displays[0] ?? null;
}

/**
 * Window rectangle and the rail centre inside it.
 * The rail centre is the window centre, except near the top and bottom of the work area: the window stops there
 * and anchorY moves inside the window instead.
 */
export function placeWindow({ workArea, edge, offsetY }) {
  const wa = {
    x: Math.round(workArea.x), y: Math.round(workArea.y),
    width: Math.round(workArea.width), height: Math.round(workArea.height),
  };
  const width = Math.min(WINDOW_WIDTH, wa.width);
  const height = Math.min(WINDOW_MAX_HEIGHT, wa.height);
  const centre = Math.round(wa.y + clamp(Number.isFinite(offsetY) ? offsetY : 0.4, 0, 1) * wa.height);
  const y = Math.round(clamp(centre - height / 2, wa.y, wa.y + wa.height - height));
  const x = edge === 'left' ? wa.x : wa.x + wa.width - width;
  return { bounds: { x, y, width, height }, anchorY: centre - y };
}

/**
 * The camera housing of a display, in points: { width, height, real }.
 *
 * Electron does not pass on NSScreen's safe area, so it is worked out. Every built-in Mac display is 16:10, except the
 * ones with a notch: they have an extra strip on top (3024x1964, 3456x2234, 2560x1664, 2880x1864 pixels), in every
 * scaled resolution. With "Scale to fit below built-in camera" the strip is gone, and so is the notch.
 * Its size is a fixed part of the panel's width: 185 x 32 points on a 14" at 1512 and on a 16" at 1728. Reported from
 * other Macs and scalings: 179 x 32 at 1470, 220 x 38 at 2056. Both come out of the same two fractions.
 * real: false = no notch known. The size is then that of a tab as high as the menu bar.
 */
export function notchOf(display, notchWidth = null) {
  const { width, height } = display.bounds;
  const ratio = width / height;
  const real = Boolean(display.internal) && ratio > 1.53 && ratio < 1.555;
  const across = ratio < 1.5423 ? 1512 : 1728; // 13" and 14", or 15" and 16": the same notch on a wider panel
  const bar = display.workArea.y - display.bounds.y;
  return {
    width: Math.round(notchWidth ?? (real ? (185 / across) * width : 180)),
    height: real ? Math.round((32 / across) * width) : bar >= 20 && bar <= 50 ? Math.round(bar) : 24,
    real,
  };
}

/** Window in notch mode: at the top centre of the whole display, over the menu bar. The notch is at its centre. */
export function placeNotch({ bounds }) {
  const width = Math.min(NOTCH_WINDOW.width, Math.round(bounds.width));
  return {
    x: Math.round(bounds.x + (bounds.width - width) / 2), y: Math.round(bounds.y),
    width, height: Math.min(NOTCH_WINDOW.height, Math.round(bounds.height)),
  };
}

/** offsetY (0..1) that puts the rail centre at a global y coordinate. */
export function offsetForCentre(workArea, centreY) {
  if (!(workArea.height > 0)) return 0.5;
  return clamp((centreY - workArea.y) / workArea.height, 0, 1);
}

export function centreForOffset(workArea, offsetY) {
  return workArea.y + offsetY * workArea.height;
}

export function contains(rect, point, margin = 0) {
  return point.x >= rect.x - margin && point.x < rect.x + rect.width + margin
    && point.y >= rect.y - margin && point.y < rect.y + rect.height + margin;
}

export function sameRect(a, b) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}
