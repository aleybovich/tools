/** Page zoom and viewport helpers. */

import { clamp } from "../../lib/geometry.js";
import { ZOOM_MAX, ZOOM_MIN, ZOOM_STEP } from "../constants.js";
import { state } from "../state.js";
import { $, $$ } from "../utils/dom.js";

/**
 * Each `.page-wrap` reserves the zoomed size in the layout while its
 * `.page-content` child keeps the unzoomed size and is scaled visually, so
 * object coordinates never depend on the zoom level.
 */
export function applyZoom() {
  $$(".page-wrap").forEach((wrap, index) => {
    const size = state.pages[index];
    if (!size) return;
    wrap.style.width = `${size.width * state.zoom}px`;
    wrap.style.height = `${size.height * state.zoom}px`;
    wrap.firstElementChild.style.transform = `scale(${state.zoom})`;
  });
  $("#zoomLabel").textContent = `${Math.round(state.zoom * 100)}%`;
}

function changeZoom(delta) {
  // Round away the floating-point drift that repeated 0.1 steps accumulate.
  state.zoom = clamp(Math.round((state.zoom + delta) * 100) / 100, ZOOM_MIN, ZOOM_MAX);
  applyZoom();
}

/** Convert a pointer event to unzoomed coordinates inside a page's overlay layer. */
export function pointInLayer(event, layer) {
  const rect = layer.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) / state.zoom,
    y: (event.clientY - rect.top) / state.zoom,
  };
}

/** Index of the page occupying most of the visible stage, for placing new objects. */
export function mostVisiblePageIndex() {
  const stage = $("#stage").getBoundingClientRect();
  let best = 0;
  let bestVisible = 0;
  $$(".page-wrap").forEach((wrap, index) => {
    const rect = wrap.getBoundingClientRect();
    const visible = Math.min(rect.bottom, stage.bottom) - Math.max(rect.top, stage.top);
    if (visible > bestVisible) {
      best = index;
      bestVisible = visible;
    }
  });
  return best;
}

/** The top-left corner of the visible part of a page, in unzoomed page coordinates. */
export function visibleOriginOfPage(pageIndex) {
  const wrap = $$(".page-wrap")[pageIndex];
  if (!wrap) return { x: 0, y: 0 };
  const stage = $("#stage").getBoundingClientRect();
  const rect = wrap.getBoundingClientRect();
  return {
    x: Math.max(0, stage.left - rect.left) / state.zoom,
    y: Math.max(0, stage.top - rect.top) / state.zoom,
  };
}

export function initZoomControls() {
  $("#zoomIn").addEventListener("click", () => changeZoom(ZOOM_STEP));
  $("#zoomOut").addEventListener("click", () => changeZoom(-ZOOM_STEP));
}
