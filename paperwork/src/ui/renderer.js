/** Renders `state.objects` into the overlay layer that sits on top of each page canvas. */

import { cssGenericFamily } from "../../lib/fonts.js";
import { applyRowCollapse } from "../../lib/row-collapse.js";
import { isMultilineTextObject } from "../../lib/text-layout.js";
import {
  describeObject,
  isImportedGraphic,
  isImportedObject,
  isRotatedText,
  isTextObject,
} from "../object-types.js";
import { state } from "../state.js";
import { $$, el } from "../utils/dom.js";
import { appendPdfTextPreview, hasCanvasPreview } from "./text-preview.js";

/** Find the element currently rendered for an object. */
export function objectElement(id) {
  return $$(".object").find((element) => element.dataset.id === id) ?? null;
}

export function setElementBox(element, object) {
  Object.assign(element.style, {
    left: `${object.x}px`,
    top: `${object.y}px`,
    width: `${object.w}px`,
    height: `${object.h}px`,
  });
}

/**
 * Show a page with table rows removed: a copy of the page canvas with every
 * row collapse applied, layered over the original.
 */
function renderRowCollapsePreview(layer, pageIndex) {
  const collapses = state.objects.filter((object) => object.page === pageIndex && object.type === "rowCollapse");
  if (!collapses.length) return;
  const original = $$(".pdf-canvas")[pageIndex];
  if (!original) return;
  const preview = document.createElement("canvas");
  preview.className = "row-collapse-preview";
  preview.width = original.width;
  preview.height = original.height;
  const context = preview.getContext("2d");
  context.drawImage(original, 0, 0, original.width, original.height);
  const scale = original.width / state.pages[pageIndex].width;
  collapses.forEach((collapse) => applyRowCollapse(context, collapse, scale));
  layer.append(preview);
}

/**
 * Rotate an element like its text: about the start of the baseline, which is
 * `originX`/`originY` inside the element's box.
 */
function applyTextRotation(element, object, originX = 0, originY = object.baselineOffset || object.fontSize * 0.9) {
  if (!isRotatedText(object)) return;
  element.style.transformOrigin = `${originX}px ${originY}px`;
  element.style.transform = `rotate(${object.textRotation}deg)`;
}

/** White patch hiding where a moved, edited, or removed PDF element was originally painted. */
function createSourceCover(object) {
  const cover = document.createElement("div");
  cover.className = "deleted-cover";
  const horizontalPadding = object.type === "pdfText" ? 3 : 1;
  const verticalPadding = object.type === "pdfText" ? 2 : 1;
  Object.assign(cover.style, {
    left: `${object.sourceX - horizontalPadding}px`,
    top: `${object.sourceY - verticalPadding}px`,
    width: `${object.sourceW + horizontalPadding * 2}px`,
    height: `${object.sourceH + verticalPadding * 2}px`,
  });
  if (object.type === "pdfText") {
    const baseline = object.baselineOffset || object.fontSize * 0.9;
    applyTextRotation(cover, object, horizontalPadding, verticalPadding + baseline);
  }
  return cover;
}

function objectClassName(object, multiline) {
  return [
    "object",
    object.type,
    object.id === state.selected && "selected",
    object.modified && "modified",
    object.matchedTextStyle && "matched-style",
    multiline && "multiline",
  ].filter(Boolean).join(" ");
}

function objectTooltip(object) {
  if (object.type === "pdfText") return "PDF text - click to edit or drag to move";
  return isImportedObject(object) ? describeObject(object) : "";
}

function applyTextAppearance(element, object, multiline) {
  element.textContent = object.text;
  const embeddedFamily = object.fontCssFamily ? `"${object.fontCssFamily}", ` : "";
  let lineHeight = "1.2";
  if (multiline) lineHeight = `${Number(object.lineHeight) || object.fontSize * 1.2}px`;
  else if (object.type === "pdfText") lineHeight = "normal";
  Object.assign(element.style, {
    fontSize: `${object.fontSize}px`,
    color: object.color,
    fontFamily: `${embeddedFamily}"${object.fontFamily || "Arial"}", ${cssGenericFamily(object)}`,
    fontWeight: object.usesEmbeddedFont ? "400" : String(object.fontWeight || 400),
    fontStyle: object.fontStyle || "normal",
    textAlign: object.align,
    lineHeight,
  });
  applyTextRotation(element, object);
  if (hasCanvasPreview(object)) appendPdfTextPreview(element, object);
}

/** Largest table font (px) and its share of the row height; mirrors the PDF export. */
const TABLE_FONT_SIZE = 10;
const TABLE_FONT_ROW_RATIO = 0.42;

function createTable(object) {
  const fontSize = Math.min(TABLE_FONT_SIZE, (object.h / object.cells.length) * TABLE_FONT_ROW_RATIO);
  const rows = object.cells.map((row) => el("tr", {}, row.map((cell) => el("td", {}, cell))));
  // The export draws equal rows; without a height, empty rows would collapse here.
  for (const row of rows) row.style.height = `${100 / rows.length}%`;
  const table = el("table", {}, el("tbody", {}, rows));
  table.style.fontSize = `${fontSize}px`;
  return table;
}

function createObjectElement(object) {
  const element = document.createElement("div");
  const multiline = isTextObject(object) && isMultilineTextObject(object);
  element.className = objectClassName(object, multiline);
  element.dataset.id = object.id;
  element.title = objectTooltip(object);
  setElementBox(element, object);

  if (isTextObject(object)) applyTextAppearance(element, object, multiline);
  if (object.type === "whiteout") element.style.background = object.color;
  if (object.type === "image" || (isImportedGraphic(object) && object.modified)) {
    element.style.backgroundImage = `url("${object.src}")`;
  }
  if (object.type === "table") element.append(createTable(object));

  const handle = document.createElement("i");
  handle.className = "handle se";
  element.append(handle);
  return element;
}

/** Rebuild every page's overlay from the current state. */
export function renderObjects() {
  const layers = $$(".overlay-layer");
  layers.forEach((layer, pageIndex) => {
    layer.replaceChildren();
    renderRowCollapsePreview(layer, pageIndex);
  });

  // Covers go below every object so moved elements stay visible over their old position.
  for (const object of state.objects) {
    if (!isImportedObject(object) || (!object.deleted && !object.modified)) continue;
    layers[object.page]?.append(createSourceCover(object));
  }

  for (const object of state.objects) {
    if (object.deleted || object.type === "rowCollapse") continue;
    layers[object.page]?.append(createObjectElement(object));
  }
}

/** Update only the selection highlight, leaving the object elements in place. */
export function renderSelection() {
  for (const element of $$(".object")) {
    element.classList.toggle("selected", element.dataset.id === state.selected);
  }
}
