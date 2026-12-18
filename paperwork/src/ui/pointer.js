/** Pointer interaction on the pages: placing, selecting, moving, and resizing objects. */

import { clamp } from "../../lib/geometry.js";
import { pushHistory, snapshot } from "../history.js";
import { createTextObject, createWhiteoutObject } from "../object-factory.js";
import { isImportedObject, isTextObject } from "../object-types.js";
import { findObject, notify, select, state } from "../state.js";
import { $ } from "../utils/dom.js";
import { setElementBox } from "./renderer.js";
import { makeCellEditable, startTextEdit } from "./text-editing.js";
import { hasCanvasPreview, refreshPdfTextPreview } from "./text-preview.js";
import { setTool } from "./tools.js";
import { pointInLayer } from "./zoom.js";

/** Pointer travel (in page pixels) before a press counts as a drag rather than a click. */
const DRAG_THRESHOLD = 3;
const MIN_OBJECT_SIZE = 5;

/** A press on empty page area: deselect, or place a new object with the active tool. */
function onLayerDown(event, layer) {
  select(null);
  if (state.tool !== "text" && state.tool !== "whiteout") return;

  const point = pointInLayer(event, layer);
  const page = Number(layer.parentElement.dataset.page);
  const before = snapshot();
  const object = state.tool === "text" ? createTextObject(page, point) : createWhiteoutObject(page, point);

  state.objects.push(object);
  state.selected = object.id;
  pushHistory(before);
  notify({ objects: true, selection: true });
  setTool("select");
  if (object.type === "text") startTextEdit(object.id);
}

function onDrag(event) {
  const drag = state.drag;
  const object = findObject(drag.id);
  const dx = (event.clientX - drag.startX) / state.zoom;
  const dy = (event.clientY - drag.startY) / state.zoom;
  if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
  drag.moved = true;
  const page = state.pages[object.page];
  if (isImportedObject(object)) object.modified = true;

  if (drag.mode === "move") {
    object.x = clamp(drag.x + dx, 0, page.width - object.w);
    object.y = clamp(drag.y + dy, 0, page.height - object.h);
  } else {
    object.w = clamp(drag.w + dx, MIN_OBJECT_SIZE, page.width - object.x);
    object.h = clamp(drag.h + dy, MIN_OBJECT_SIZE, page.height - object.y);
  }
  // Update the element in place; a full re-render would drop the pointer capture.
  const element = event.currentTarget;
  setElementBox(element, object);
  if (hasCanvasPreview(object)) refreshPdfTextPreview(element, object, element.querySelector(".handle"));
}

function endDrag(event) {
  if (!state.drag) return;
  const drag = state.drag;
  const object = findObject(drag.id);
  state.drag = null;
  event.currentTarget.removeEventListener("pointermove", onDrag);
  event.currentTarget.removeEventListener("pointerup", endDrag);

  if (drag.moved) pushHistory(drag.before);
  // A click without movement on text opens it for editing.
  if (!drag.moved && drag.mode === "move" && object && isTextObject(object)) {
    startTextEdit(drag.id);
    return;
  }
  notify({ objects: true });
}

/** A press on an object: select it and start a potential move or resize. */
function onObjectDown(event, element) {
  const id = element.dataset.id;
  const object = findObject(id);
  if (!object) return;
  select(id);

  const cell = event.target.closest("td");
  if (cell) {
    makeCellEditable(cell, object);
    return;
  }

  state.drag = {
    id,
    mode: event.target.classList.contains("handle") ? "resize" : "move",
    startX: event.clientX,
    startY: event.clientY,
    x: object.x,
    y: object.y,
    w: object.w,
    h: object.h,
    before: snapshot(),
    moved: false,
  };
  element.setPointerCapture(event.pointerId);
  element.addEventListener("pointermove", onDrag);
  element.addEventListener("pointerup", endDrag);
  event.preventDefault();
}

export function initPointerInteractions() {
  // Delegated so the renderer can rebuild object elements without rebinding.
  $("#pages").addEventListener("pointerdown", (event) => {
    const element = event.target.closest(".object");
    if (element) onObjectDown(event, element);
    else if (event.target.classList.contains("overlay-layer")) onLayerDown(event, event.target);
  });
}
