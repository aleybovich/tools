/** Pointer interaction on the pages: placing, selecting, moving, and resizing objects. */

import { clamp } from "../../lib/geometry.js";
import { addTextBox, clampPositionToPage, markImportedObjectModified } from "../commands.js";
import { pushHistory, snapshot } from "../history.js";
import { createWhiteoutObject } from "../object-factory.js";
import { isTextObject } from "../object-types.js";
import { findObject, notify, select, state } from "../state.js";
import { $ } from "../utils/dom.js";
import { setElementBox } from "./renderer.js";
import { startCellEdit, startTextEdit } from "./text-editing.js";
import { hasCanvasPreview, refreshPdfTextPreview } from "./text-preview.js";
import { isPlacementTool, setTool } from "./tools.js";
import { pointInLayer } from "./zoom.js";

/** Pointer travel (in page pixels) before a press counts as a drag rather than a click. */
const DRAG_THRESHOLD = 3;
const MIN_OBJECT_SIZE = 5;

/** The move or resize in progress, if any. */
let drag = null;

const isInlineEditor = (node) => Boolean(node) && (node.matches?.("textarea") || node.isContentEditable);
const isEditable = (node) => Boolean(node) && (node.matches?.("input, textarea, select") || node.isContentEditable);

/**
 * Finish whatever is being typed (an inline editor, or a field in the
 * properties panel) before handling a press on the page. Committing can
 * re-render the objects, so the caller must look its target up again.
 */
function commitActiveField() {
  const active = document.activeElement;
  if (!isEditable(active)) return false;
  active.blur();
  return true;
}

/** A press on empty page area: deselect, or place a new object with the active tool. */
function onLayerDown(event, layer) {
  if (!isPlacementTool(state.tool)) {
    select(null);
    return;
  }

  const pageIndex = Number(layer.dataset.page);
  const point = pointInLayer(event, layer);
  if (state.tool === "text") {
    const object = addTextBox(pageIndex, point);
    setTool("select");
    startTextEdit(object.id);
    return;
  }

  const before = snapshot();
  const object = createWhiteoutObject(pageIndex, point);
  Object.assign(object, clampPositionToPage(object, state.pages[pageIndex]));
  state.objects.push(object);
  state.selected = object.id;
  pushHistory(before);
  notify({ objects: true, selection: true });
  setTool("select");
}

function onDragMove(event) {
  const object = drag && findObject(drag.id);
  if (!object) return;
  const dx = (event.clientX - drag.startX) / state.zoom;
  const dy = (event.clientY - drag.startY) / state.zoom;
  if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
  drag.moved = true;
  const page = state.pages[object.page];
  markImportedObjectModified(object);

  if (drag.mode === "move") {
    Object.assign(object, clampPositionToPage(object, page, drag.x + dx, drag.y + dy));
  } else {
    object.w = clamp(drag.w + dx, MIN_OBJECT_SIZE, page.width - object.x);
    object.h = clamp(drag.h + dy, MIN_OBJECT_SIZE, page.height - object.y);
  }
  // Update the element in place; a full re-render would drop the pointer capture.
  const element = event.currentTarget;
  element.classList.toggle("modified", Boolean(object.modified));
  setElementBox(element, object);
  if (hasCanvasPreview(object)) refreshPdfTextPreview(element, object, element.querySelector(".handle"));
}

function endDrag(event) {
  if (!drag) return;
  const finished = drag;
  drag = null;
  const element = event.currentTarget;
  element.removeEventListener("pointermove", onDragMove);
  element.removeEventListener("pointerup", endDrag);
  element.removeEventListener("pointercancel", endDrag);

  if (finished.moved) {
    pushHistory(finished.before);
    notify({ objects: true });
    return;
  }
  // A click without movement on text opens it for editing.
  const object = findObject(finished.id);
  const clicked = event.type === "pointerup" && finished.mode === "move";
  if (clicked && object && isTextObject(object)) startTextEdit(finished.id);
}

/** A press on an object: select it and start a potential move or resize. */
function onObjectDown(event, element, target) {
  const id = element.dataset.id;
  const object = findObject(id);
  if (!object) return;
  select(id);

  drag = {
    id,
    mode: target.classList.contains("handle") ? "resize" : "move",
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
  element.addEventListener("pointermove", onDragMove);
  element.addEventListener("pointerup", endDrag);
  element.addEventListener("pointercancel", endDrag);
  event.preventDefault();
}

function onPointerDown(event) {
  if (event.button !== 0 || isInlineEditor(event.target)) return;
  let target = event.target;
  if (commitActiveField()) target = document.elementFromPoint(event.clientX, event.clientY);
  if (!target) return;

  const element = target.closest(".object");
  if (element) onObjectDown(event, element, target);
  else if (target.classList.contains("overlay-layer")) onLayerDown(event, target);
}

/**
 * Focus is managed explicitly (see `commitActiveField`). The default action
 * would take it away from an editor opened by this same press, and start a
 * text selection while dragging.
 */
function onMouseDown(event) {
  if (!isInlineEditor(event.target)) event.preventDefault();
}

function onDoubleClick(event) {
  // The press captured the pointer on the object, so the event targets the object, not the cell.
  const cell = document.elementFromPoint(event.clientX, event.clientY)?.closest(".object.table td");
  if (!cell || cell.isContentEditable) return;
  const object = findObject(cell.closest(".object").dataset.id);
  if (object) startCellEdit(cell, object);
}

export function initPointerInteractions() {
  // Delegated so the renderer can rebuild object elements without rebinding.
  const pages = $("#pages");
  pages.addEventListener("pointerdown", onPointerDown);
  pages.addEventListener("mousedown", onMouseDown);
  pages.addEventListener("dblclick", onDoubleClick);
}
