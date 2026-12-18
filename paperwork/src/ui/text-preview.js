/** Canvas preview of text that should look like it does in the exported PDF. */

import { clamp } from "../../lib/geometry.js";
import { isMultilineTextObject } from "../../lib/text-layout.js";
import {
  canvasFont,
  canvasTextLines,
  drawScaledText,
  horizontalScaleOf,
  measurePdfText,
} from "../canvas-text.js";
import { FALLBACK_TEXT_COLOR } from "../constants.js";
import { usesMatchedStyle } from "../object-types.js";
import { state } from "../state.js";

/** Extra canvas around the text box so glyph overhang is not cut off. */
const PREVIEW_PADDING = 4;

/** Whether an object's text is drawn by `appendPdfTextPreview` rather than the DOM. */
export function hasCanvasPreview(object) {
  return (object.type === "pdfText" && object.modified) || (object.type === "text" && object.matchedTextStyle);
}

/** Grow a single-line PDF text box so `text` fits, respecting its alignment anchor. */
export function fitPdfTextBox(object, text = object.text) {
  if (object.type !== "pdfText") return;
  if (isMultilineTextObject(object)) return;
  const page = state.pages[object.page];
  if (!page) return;
  const requiredWidth = Math.ceil(measurePdfText(object, text) + Math.max(4, object.fontSize * 0.18));
  const requiredHeight = Math.ceil(object.fontSize * ((object.fontAscent || 0.9) + (object.fontDescent || 0.2)) + 2);
  if (requiredWidth > object.w) {
    const oldRight = object.x + object.w;
    const oldCenter = object.x + object.w / 2;
    object.w = Math.min(requiredWidth, page.width);
    if (object.align === "right") object.x = oldRight - object.w;
    if (object.align === "center") object.x = oldCenter - object.w / 2;
    object.x = clamp(object.x, 0, page.width - object.w);
  }
  object.h = Math.min(page.height - object.y, Math.max(object.h, requiredHeight));
}

/**
 * Draw the object's text on a canvas inside its element, using the same line
 * breaking, alignment, and clipping rules as the PDF export.
 */
export function appendPdfTextPreview(element, object, beforeNode = null) {
  const padding = PREVIEW_PADDING;
  const multiline = isMultilineTextObject(object);
  const canvas = document.createElement("canvas");
  canvas.className = "pdf-text-preview";
  if ((object.type === "text" && object.matchedTextStyle) || multiline) {
    canvas.classList.add("clip-to-box");
  }
  canvas.width = Math.max(1, Math.ceil(object.w + padding * 2));
  canvas.height = Math.max(1, Math.ceil(object.h + padding * 2));
  Object.assign(canvas.style, {
    left: `${-padding}px`,
    top: `${-padding}px`,
    width: `${canvas.width}px`,
    height: `${canvas.height}px`,
  });

  const context = canvas.getContext("2d");
  context.fillStyle = object.color || FALLBACK_TEXT_COLOR;
  context.globalAlpha = Number.isFinite(object.textOpacity) ? object.textOpacity : 1;
  context.font = canvasFont(object, object.fontSize);
  context.textBaseline = "alphabetic";
  const scaleX = horizontalScaleOf(object);
  const lines = canvasTextLines(context, object, Math.max(1, object.w / scaleX));
  const lineHeight = Number(object.lineHeight) || object.fontSize * 1.2;
  const baselineOffset = object.baselineOffset || object.fontSize * 0.9;
  const linesInsideBox = Math.max(1, Math.floor(Math.max(0, object.h - baselineOffset) / lineHeight) + 1);
  const maximumLines = usesMatchedStyle(object) && !multiline ? lines.length : linesInsideBox;

  lines.slice(0, maximumLines).forEach((line, index) => {
    const measured = context.measureText(line).width * scaleX;
    let x = padding;
    if (object.align === "center") x = padding + (object.w - measured) / 2;
    if (object.align === "right") x = padding + object.w - measured;
    drawScaledText(context, object, line, x, padding + baselineOffset + index * lineHeight);
  });

  element.classList.add("canvas-rendered");
  if (beforeNode) element.insertBefore(canvas, beforeNode);
  else element.append(canvas);
}

/** Redraw an element's preview canvas after its object changed. */
export function refreshPdfTextPreview(element, object, beforeNode) {
  const stale = element.querySelector(".pdf-text-preview");
  if (stale) element.removeChild(stale);
  appendPdfTextPreview(element, object, beforeNode);
}
