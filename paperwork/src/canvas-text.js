/**
 * Canvas-based text measuring and drawing used to mimic how the source PDF
 * rendered its text (embedded font, horizontal scaling).
 */

import { cssGenericFamily, fitsStandardFontEncoding } from "../lib/fonts.js";
import { isMultilineTextObject, layoutWrappedText } from "../lib/text-layout.js";
import { missingFontCharacters } from "./document-fonts.js";
import { usesMatchedStyle } from "./object-types.js";
import { substituteFontFamily } from "./preview-fonts.js";
import { state } from "./state.js";

let measuringContext;

function getMeasuringContext() {
  measuringContext ??= document.createElement("canvas").getContext("2d");
  return measuringContext;
}

export const horizontalScaleOf = (object) => (Number.isFinite(object.textScaleX) ? object.textScaleX : 1);

/** Whether the export has to draw this text in another font than the one it asks for. */
function needsSubstituteFont(object) {
  if (object.fontRawName) return missingFontCharacters(object, state.fontGlyphs).length > 0;
  return !fitsStandardFontEncoding(object.text);
}

/**
 * CSS `font-family` list for a text object, led by the PDF's embedded font
 * face. The export draws a text block in a single font, so when the text
 * needs a letter its font lacks (the PDF's copy of it, or a standard PDF
 * font faced with non-Western text), the font the export would switch to
 * leads instead.
 */
export function cssFontFamily(object) {
  const families = [];
  if (needsSubstituteFont(object)) {
    const substitute = substituteFontFamily(object);
    if (substitute) families.push(substitute);
  }
  if (object.fontCssFamily) families.push(object.fontCssFamily);
  families.push(object.fontFamily || "Arial");
  return `${families.map((family) => `"${family}"`).join(", ")}, ${cssGenericFamily(object)}`;
}

/** CSS `font` shorthand for a text object. */
export function canvasFont(object, fontSize) {
  // Embedded faces already contain the bold glyphs; asking for bold would synthesise extra weight.
  const weight = object.usesEmbeddedFont ? 400 : object.fontWeight || 400;
  return `${object.fontStyle || "normal"} ${weight} ${fontSize}px ${cssFontFamily(object)}`;
}

/** Width in editor pixels of the widest line of `text` in the object's font. */
export function measurePdfText(object, text, fontSize = object.fontSize) {
  const context = getMeasuringContext();
  context.font = canvasFont(object, fontSize);
  const scaleX = horizontalScaleOf(object);
  return Math.max(0, ...String(text).split("\n").map((line) => context.measureText(line).width * scaleX));
}

/** Draw one line of text with the object's horizontal scaling applied. */
export function drawScaledText(context, object, text, x, baseline) {
  context.save();
  context.translate(x, baseline);
  context.scale(horizontalScaleOf(object), 1);
  context.fillText(text, 0, 0);
  context.restore();
}

/**
 * Split an object's text into the lines to draw. Single-line matched text
 * keeps its explicit line breaks only; everything else wraps to `maxWidth`.
 * `context.font` must already be set.
 */
export function canvasTextLines(context, object, maxWidth) {
  if (usesMatchedStyle(object) && !isMultilineTextObject(object)) {
    return String(object.text).split("\n");
  }
  return layoutWrappedText(object, String(object.text), maxWidth, (value) => context.measureText(value).width);
}

/** The lines an object's text occupies when laid out in a box `maxWidth` wide. */
export function layoutTextLines(object, maxWidth) {
  const context = getMeasuringContext();
  context.font = canvasFont(object, object.fontSize);
  return canvasTextLines(context, object, maxWidth);
}
