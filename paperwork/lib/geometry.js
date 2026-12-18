/**
 * Small geometry helpers shared by the framework-free core and the editor UI.
 * Rectangles are plain `{ x, y, w, h }` objects in editor CSS pixels.
 */

export const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value));

/**
 * Where an imported PDF element was originally painted. Falls back to the
 * current box for objects that were created in the editor.
 */
export function sourceBounds(object) {
  return {
    x: Number.isFinite(object.sourceX) ? object.sourceX : object.x,
    y: Number.isFinite(object.sourceY) ? object.sourceY : object.y,
    w: Number.isFinite(object.sourceW) ? object.sourceW : object.w,
    h: Number.isFinite(object.sourceH) ? object.sourceH : object.h,
  };
}

/** Overlapping area of two rectangles, with `second` optionally grown by `padding`. */
export function rectangleOverlap(first, second, padding = 0) {
  const left = Math.max(first.x, second.x - padding);
  const top = Math.max(first.y, second.y - padding);
  const right = Math.min(first.x + first.w, second.x + second.w + padding);
  const bottom = Math.min(first.y + first.h, second.y + second.h + padding);
  return Math.max(0, right - left) * Math.max(0, bottom - top);
}

/** Length of the overlap between two 1-D intervals. */
export function overlapWidth(leftA, rightA, leftB, rightB) {
  return Math.max(0, Math.min(rightA, rightB) - Math.max(leftA, leftB));
}
