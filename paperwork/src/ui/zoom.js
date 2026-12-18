/** Page zoom. */

import { clamp } from "../../lib/geometry.js";
import { ZOOM_MAX, ZOOM_MIN, ZOOM_STEP } from "../constants.js";
import { state } from "../state.js";
import { $, $$ } from "../utils/dom.js";

export function applyZoom() {
  $$(".page-wrap").forEach((page, index) => {
    const size = state.pages[index];
    page.style.width = `${size.width * state.zoom}px`;
    page.style.height = `${size.height * state.zoom}px`;
    page.style.transform = `scale(${state.zoom})`;
    page.style.marginBottom = `${size.height * (state.zoom - 1)}px`;
  });
  $("#zoomLabel").textContent = `${Math.round(state.zoom * 100)}%`;
}

function changeZoom(delta) {
  state.zoom = clamp(state.zoom + delta, ZOOM_MIN, ZOOM_MAX);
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

export function initZoomControls() {
  $("#zoomIn").addEventListener("click", () => changeZoom(ZOOM_STEP));
  $("#zoomOut").addEventListener("click", () => changeZoom(-ZOOM_STEP));
}
