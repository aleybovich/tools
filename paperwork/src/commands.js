/**
 * Undoable edits to objects. Each command snapshots the document, mutates
 * the state, and commits one history step.
 */

import { clamp } from "../lib/geometry.js";
import { PLAIN_TEXT_LAYOUT } from "../lib/text-layout.js";
import { layoutTextLines } from "./canvas-text.js";
import { applyFontChoice, copyTextStyle, findTextStyleSource } from "./document-fonts.js";
import { commit, snapshot } from "./history.js";
import { createTextObject } from "./object-factory.js";
import { isImportedObject, isRotatedText } from "./object-types.js";
import { notify, state } from "./state.js";
import { collapseDetectedRow } from "./table-rows.js";
import { applyTextStyle, parseTextStyleDescriptor } from "./text-style.js";
import { fitTextBox } from "./ui/text-preview.js";

/** Flag an element detected in the PDF as changed, so its original is covered and it is redrawn. */
export function markImportedObjectModified(object) {
  if (!isImportedObject(object)) return;
  object.modified = true;
  object.deleted = false;
}

/**
 * The closest position to `(x, y)` that keeps the object on its page. Rotated
 * text is anchored at the start of its baseline, so only that point is kept
 * on the page; its unrotated box says nothing about where the glyphs are.
 */
export function clampPositionToPage(object, page, x = object.x, y = object.y) {
  if (isRotatedText(object)) {
    return { x: clamp(x, 0, page.width), y: clamp(y, -object.h, page.height) };
  }
  return {
    x: clamp(x, 0, Math.max(0, page.width - object.w)),
    y: clamp(y, 0, Math.max(0, page.height - object.h)),
  };
}

/** Bring an object back to a valid state after its properties were edited. */
function normalizeEditedObject(object) {
  const page = state.pages[object.page];
  if (page) {
    object.w = clamp(object.w, 1, page.width);
    object.h = clamp(object.h, 1, page.height);
    Object.assign(object, clampPositionToPage(object, page));
  }
  markImportedObjectModified(object);
  fitTextBox(object);
}

/**
 * Apply `mutate` to an object as one undo step. `mutate` may return false to
 * signal that nothing valid was changed, in which case no step is recorded.
 */
export function updateObject(object, mutate) {
  const before = snapshot();
  if (mutate(object) === false) return false;
  normalizeEditedObject(object);
  commit(before);
  return true;
}

/** Remove an object. Elements from the PDF are only flagged, so undo and export can still see them. */
export function deleteObject(object) {
  const before = snapshot();
  if (isImportedObject(object)) {
    object.deleted = true;
    object.modified = true;
  } else {
    state.objects = state.objects.filter((candidate) => candidate.id !== object.id);
  }
  if (state.selected === object.id) state.selected = null;
  commit(before);
}

/** Remove the table row detected around a PDF text object. Returns false when none was found. */
export function removeDetectedRow(object) {
  const before = snapshot();
  if (!collapseDetectedRow(object)) return false;
  commit(before);
  return true;
}

/**
 * Set a text object in another font: one of the document's or a standard one
 * (see `document-fonts.js`). Returns false when the font id is unknown.
 */
export function setObjectFont(object, fontId) {
  return updateObject(object, () => {
    // A plain text box wraps to its width. Keep that once it is drawn in a document font.
    const wrapsNow = object.type === "text" && !object.matchedTextStyle
      && layoutTextLines(object, Math.max(1, object.w - PLAIN_TEXT_LAYOUT.paddingX * 2)).length > 1;
    if (!applyFontChoice(object, fontId, state)) return false;
    if (wrapsNow && object.matchedTextStyle) object.multiline = true;
    return true;
  });
}

/**
 * Add a text box at `point`, looking like the text around it: the nearest
 * text on the page, or failing that the body text. Returns the new object.
 */
export function addTextBox(pageIndex, point) {
  const before = snapshot();
  const object = createTextObject(pageIndex, point);
  const source = findTextStyleSource(state.objects, pageIndex, point);
  if (source) copyTextStyle(object, source, state);
  if (object.matchedTextStyle) {
    // Text in a font of the PDF is a single line: start from a minimal box and let it grow to what the font needs.
    // A plain box wraps inside its width instead, so it keeps the default size.
    object.w = 1;
    object.h = 1;
    fitTextBox(object);
  }
  Object.assign(object, clampPositionToPage(object, state.pages[pageIndex]));
  state.objects.push(object);
  state.selected = object.id;
  commit(before);
  notify({ selection: true });
  return object;
}

/** Parse a pasted style string and apply it. Throws when the string is not a valid style. */
export function applyStyleString(object, styleString) {
  const style = parseTextStyleDescriptor(styleString);
  updateObject(object, () => applyTextStyle(object, style, state.fontFaces));
}

const TABLE_EDITS = {
  "add-row": (object) => {
    const rowHeight = object.h / object.cells.length;
    object.cells.push(Array(object.cells[0].length).fill(""));
    object.h += rowHeight;
  },
  "remove-row": (object) => {
    if (object.cells.length <= 1) return;
    const rowHeight = object.h / object.cells.length;
    object.cells.pop();
    object.h -= rowHeight;
  },
  "add-col": (object) => object.cells.forEach((row) => row.push("")),
  "remove-col": (object) => {
    if (object.cells[0].length <= 1) return;
    object.cells.forEach((row) => row.pop());
  },
};

/** Add or remove a row or column at the end of an added table. */
export function editTable(object, action) {
  const before = snapshot();
  TABLE_EDITS[action]?.(object);
  commit(before);
}
