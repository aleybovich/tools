/**
 * Reusable text styles: a compact string describing a text object's font,
 * size, colour, and metrics that can be copied from PDF text and applied to
 * another text box so added text matches the document.
 */

import { clamp } from "../lib/geometry.js";
import { FONT_SIZE_MAX, FONT_SIZE_MIN, NEW_TEXT_COLOR, TEXT_ALIGNMENTS, TEXT_STYLE_PREFIX } from "./constants.js";

function styleNumber(value, fallback, digits = 3) {
  return Number((Number.isFinite(value) ? value : fallback).toFixed(digits));
}

/** Serialise an object's typography as a string the user can copy to another text box. */
export function textStyleDescriptor(object) {
  const fontSize = Number.isFinite(object.fontSize) ? object.fontSize : 16;
  return `${TEXT_STYLE_PREFIX}${JSON.stringify({
    v: 1,
    font: object.fontRawName || object.fontDisplayName || object.fontFamily || "Helvetica",
    display: object.fontDisplayName || object.fontFamily || "Helvetica",
    family: object.fontFamily || "Helvetica",
    size: styleNumber(fontSize, 16),
    weight: Number(object.fontWeight) || 400,
    slant: object.fontStyle || "normal",
    color: object.color || NEW_TEXT_COLOR,
    align: object.align || "left",
    scaleX: styleNumber(object.textScaleX, 1),
    // Part of the width `scaleX` describes; without it the width would go between the words.
    spacing: styleNumber(object.letterSpacing, 0),
    opacity: styleNumber(object.textOpacity, 1),
    ascent: styleNumber(object.fontAscent, 0.9),
    descent: styleNumber(object.fontDescent, 0.2),
    baseline: styleNumber((object.baselineOffset || fontSize * 0.9) / fontSize, 0.9),
  })}`;
}

/** Parse and validate a pasted style string. Throws when it is not a usable style. */
export function parseTextStyleDescriptor(value) {
  const source = String(value || "").trim();
  const payload = source.startsWith(TEXT_STYLE_PREFIX) ? source.slice(TEXT_STYLE_PREFIX.length) : source;
  const style = JSON.parse(payload);
  if (!style || style.v !== 1 || typeof style.font !== "string") throw new Error("Unsupported text style");
  if (!/^#[0-9a-f]{6}$/i.test(style.color || "")) throw new Error("Invalid text color");
  const align = TEXT_ALIGNMENTS.includes(style.align) ? style.align : "left";
  const slant = ["normal", "italic", "oblique"].includes(style.slant) ? style.slant : "normal";
  return {
    font: style.font.slice(0, 160),
    display: String(style.display || style.font).slice(0, 160),
    family: String(style.family || "Helvetica").slice(0, 160),
    size: clamp(Number(style.size) || 16, FONT_SIZE_MIN, FONT_SIZE_MAX),
    weight: clamp(Number(style.weight) || 400, 100, 900),
    slant,
    color: style.color.toLowerCase(),
    align,
    scaleX: clamp(Number(style.scaleX) || 1, 0.5, 2),
    letterSpacing: clamp(Number(style.spacing) || 0, -0.2, 2),
    opacity: clamp(Number(style.opacity) || 1, 0.1, 1),
    ascent: clamp(Number(style.ascent) || 0.9, 0.3, 1.5),
    descent: clamp(Number(style.descent) || 0.2, 0, 0.8),
    baseline: clamp(Number(style.baseline) || 0.9, 0.3, 1.5),
  };
}

/**
 * Apply a parsed style to a text object. `fontFaces` maps raw PDF font names
 * to the CSS families available for the open document.
 */
export function applyTextStyle(object, style, fontFaces) {
  const embeddedFamily = fontFaces[style.font] || null;
  object.fontRawName = style.font;
  object.fontDisplayName = style.display;
  object.fontFamily = style.family;
  object.fontCssFamily = embeddedFamily;
  object.usesEmbeddedFont = Boolean(embeddedFamily);
  // A paragraph's line pitch is stored in pixels and has to follow the size.
  if (Number.isFinite(object.lineHeight) && object.fontSize > 0) object.lineHeight *= style.size / object.fontSize;
  object.fontSize = style.size;
  object.fontWeight = style.weight;
  object.fontStyle = style.slant;
  object.color = style.color;
  object.align = style.align;
  object.textScaleX = style.scaleX;
  if (style.letterSpacing) object.letterSpacing = style.letterSpacing;
  else delete object.letterSpacing;
  object.textOpacity = style.opacity;
  object.fontAscent = style.ascent;
  object.fontDescent = style.descent;
  object.baselineOffset = style.size * style.baseline;
  object.matchedTextStyle = true;
}
