/**
 * Canvas-based text measuring and drawing used to mimic how the source PDF
 * rendered its text (embedded font, horizontal scaling).
 */

import { cssGenericFamily, fitsStandardFontEncoding, genericFontFamily } from "../lib/fonts.js";
import { isMultilineTextObject, layoutWrappedText } from "../lib/text-layout.js";
import { fontSource, missingFontCharacters } from "./document-fonts.js";
import { usesMatchedStyle } from "./object-types.js";
import { substituteFontFamily } from "./preview-fonts.js";
import { state } from "./state.js";

let measuringContext;

function getMeasuringContext() {
  measuringContext ??= document.createElement("canvas").getContext("2d");
  return measuringContext;
}

export const horizontalScaleOf = (object) => (Number.isFinite(object.textScaleX) ? object.textScaleX : 1);

/** CSS families that stand for the standard PDF fonts. */
const STANDARD_CSS_FAMILIES = {
  sans: ["Helvetica", "Arial"],
  serif: ["Times New Roman", "Times"],
  mono: ["Courier New", "Courier"],
};

const familyList = (families, object) => (
  `${families.map((family) => `"${family}"`).join(", ")}, ${cssGenericFamily(object)}`
);

/** The font a text object asks for: the PDF's embedded font face, or the family it names. */
function ownFont(object) {
  const families = [...(object.fontCssFamily ? [object.fontCssFamily] : []), object.fontFamily || "Arial"];
  // Embedded faces already contain the bold glyphs; asking for bold would synthesise extra weight.
  return { family: familyList(families, object), weight: object.usesEmbeddedFont ? 400 : object.fontWeight || 400 };
}

const fontShorthand = (object, fontSize, { family, weight }) => (
  `${object.fontStyle || "normal"} ${weight} ${fontSize}px ${family}`
);

/**
 * CSS `font` shorthand for text exactly as the source PDF shows it: always
 * in its own font. Detection measures with this while a PDF is being opened,
 * before anything is known about what the export can draw.
 */
export const sourceCanvasFont = (object, fontSize) => fontShorthand(object, fontSize, ownFont(object));

/** Width in editor pixels of source text in its own font, before any horizontal scaling. */
export function sourceTextWidth(object, text) {
  const context = getMeasuringContext();
  context.font = sourceCanvasFont(object, object.fontSize);
  return context.measureText(text).width;
}

/**
 * The CSS `font-family` list and weight to show a text object in.
 *
 * Normally that is the PDF's embedded font face, or the family the object
 * names. The export, however, draws a text block in a single font: when the
 * text needs a letter its font lacks (the PDF's copy of it, or a standard
 * PDF font faced with non-Western text), or the font is not one of this
 * PDF, the whole block goes to the installed font of that name, else to a
 * standard PDF font, else to a bundled font. The editor shows it that way.
 */
export function previewFont(object) {
  const source = fontSource(object, state.fontGlyphs);
  const text = String(object.text ?? "");
  if (source !== "other" && !missingFontCharacters(object, state.fontGlyphs).length) return ownFont(object);
  const substitute = substituteFontFamily(object, { bundled: !fitsStandardFontEncoding(text) });
  const families = [...(substitute ? [substitute] : []), ...STANDARD_CSS_FAMILIES[genericFontFamily(object)]];
  return { family: familyList(families, object), weight: object.fontWeight || 400 };
}

/** CSS `font` shorthand for a text object. */
export function canvasFont(object, fontSize) {
  return fontShorthand(object, fontSize, previewFont(object));
}

/** Width in editor pixels of one line of text in the object's font, before its horizontal scaling. */
export function naturalTextWidth(object, line) {
  const context = getMeasuringContext();
  context.font = canvasFont(object, object.fontSize);
  return context.measureText(line).width;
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
