/**
 * The fonts a text object can be set in: those found in the open PDF and the
 * three standard PDF families. Also picks the style a new text box starts
 * with, taken from the text around it.
 */

import { fitsStandardFontEncoding, genericFontFamily, isStandardFontName } from "../lib/fonts.js";
import { createGlyphMatcher, fontIdentityKey } from "../lib/source-fonts.js";
import { isRotatedText, isTextObject } from "./object-types.js";
import { readableFontName } from "./pdf/fonts.js";

/** A new text box copies text no further away than this (editor pixels, about 5 cm). */
const NEAREST_TEXT_DISTANCE = 200;
const STANDARD_PREFIX = "standard:";

/** Fonts every PDF viewer has; they are not embedded and cover Western text only. */
export const STANDARD_FONTS = Object.freeze([
  Object.freeze({ id: `${STANDARD_PREFIX}sans`, label: "Helvetica", family: "Helvetica", rawName: "Helvetica" }),
  Object.freeze({ id: `${STANDARD_PREFIX}serif`, label: "Times", family: "Times New Roman", rawName: "Times-Roman" }),
  Object.freeze({ id: `${STANDARD_PREFIX}mono`, label: "Courier", family: "Courier New", rawName: "Courier" }),
]);

/** Fields that tie a text object to a font of the document. */
const DOCUMENT_FONT_FIELDS = [
  "fontRawName",
  "fontDisplayName",
  "fontCssFamily",
  "usesEmbeddedFont",
  "fontWeight",
  "fontStyle",
  "fontAscent",
  "fontDescent",
  "baselineOffset",
  "textScaleX",
  "letterSpacing",
  "textOpacity",
  "matchedTextStyle",
  "multiline",
  "lineHeight",
];

const characterCount = (object) => String(object.text || "").replace(/\s/g, "").length;

function median(values) {
  const sorted = [...values].sort((first, second) => first - second);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : undefined;
}

/** The item whose `valueOf` is the median among those with a finite value, or undefined. */
function medianBy(items, valueOf) {
  const sorted = items.filter((item) => Number.isFinite(valueOf(item)))
    .sort((first, second) => valueOf(first) - valueOf(second));
  return sorted[Math.floor(sorted.length / 2)];
}

/** "TimesNewRomanPS Bold" -> "Times New Roman PS Bold". */
const spacedName = (name) => name.replace(/([a-z])([A-Z])/g, "$1 $2");

/**
 * Describe each font used by the text detected in a PDF, most used first.
 * A profile is `{ id, label, family, weight, slant, ascent, descent,
 * baseline, scaleX, characters }`: `id` is the PDF's raw font name,
 * `baseline` the distance from the top of a line to its baseline as a share
 * of the font size, and `scaleX` the typical horizontal scaling.
 */
export function collectDocumentFonts(objects) {
  const groups = new Map();
  for (const object of objects) {
    if (object.type !== "pdfText" || !object.fontRawName) continue;
    if (!groups.has(object.fontRawName)) groups.set(object.fontRawName, []);
    groups.get(object.fontRawName).push(object);
  }

  const fonts = [...groups.entries()].map(([rawName, members]) => {
    const [first] = members;
    const ratios = members
      .filter((object) => object.fontSize > 0 && Number.isFinite(object.baselineOffset))
      .map((object) => object.baselineOffset / object.fontSize);
    // Detection folds letter spacing into the horizontal scale. The typical
    // scale is that of unspaced text; a font only ever letter-spaced keeps
    // the spacing of its typical line together with that line's scale.
    const unspaced = members.filter((object) => !object.letterSpacing);
    const typical = medianBy(unspaced.length ? unspaced : members, (object) => object.textScaleX);
    return {
      id: rawName,
      label: spacedName(first.fontDisplayName || readableFontName(rawName)),
      family: first.fontFamily || "Arial",
      weight: Number(first.fontWeight) || 400,
      slant: first.fontStyle || "normal",
      ascent: Number.isFinite(first.fontAscent) ? first.fontAscent : 0.9,
      descent: Number.isFinite(first.fontDescent) ? first.fontDescent : 0.2,
      baseline: median(ratios) ?? 0.9,
      scaleX: Number.isFinite(typical?.textScaleX) ? typical.textScaleX : 1,
      letterSpacing: unspaced.length ? 0 : Number(typical?.letterSpacing) || 0,
      characters: members.reduce((sum, object) => sum + characterCount(object), 0),
    };
  }).sort((first, second) => second.characters - first.characters);

  // Two subsets of one font look the same by name; number them so both can be chosen.
  const seen = new Map();
  for (const font of fonts) {
    const count = (seen.get(font.label) || 0) + 1;
    seen.set(font.label, count);
    if (count > 1) font.label = `${font.label} (${count})`;
  }
  return fonts;
}

/** The id, among `fonts` and the standard fonts, of the font a text object is set in. */
export function currentFontId(object, fonts) {
  if (object.fontRawName) {
    if (fonts.some((font) => font.id === object.fontRawName)) return object.fontRawName;
    const standard = STANDARD_FONTS.find((font) => font.rawName === object.fontRawName);
    // A font from elsewhere (for example a pasted style) is identified by its own name.
    return standard ? standard.id : object.fontRawName;
  }
  return `${STANDARD_PREFIX}${genericFontFamily(object)}`;
}

function applyDocumentFont(object, font, fontFaces) {
  const cssFamily = fontFaces[font.id] || null;
  Object.assign(object, {
    fontRawName: font.id,
    fontDisplayName: font.label,
    fontFamily: font.family,
    fontCssFamily: cssFamily,
    usesEmbeddedFont: Boolean(cssFamily),
    fontWeight: font.weight,
    fontStyle: font.slant,
    fontAscent: font.ascent,
    fontDescent: font.descent,
    baselineOffset: object.fontSize * font.baseline,
    textScaleX: font.scaleX,
  });
  if (font.letterSpacing) object.letterSpacing = font.letterSpacing;
  else delete object.letterSpacing;
  if (object.type === "text") {
    object.matchedTextStyle = true;
    if (!Number.isFinite(object.textOpacity)) object.textOpacity = 1;
  }
}

function applyStandardFont(object, font) {
  if (object.type === "text") {
    // Back to a plain text box: nothing of a document font may linger.
    for (const field of DOCUMENT_FONT_FIELDS) delete object[field];
    object.fontFamily = font.family;
    return;
  }
  Object.assign(object, {
    fontRawName: font.rawName,
    fontDisplayName: font.label,
    fontFamily: font.family,
    fontCssFamily: null,
    usesEmbeddedFont: false,
    fontWeight: 400,
    fontStyle: "normal",
    textScaleX: 1,
  });
  delete object.letterSpacing;
}

/**
 * Set a text object in the font with the given id (see `currentFontId`).
 * Size, colour, and alignment are kept. Returns false for an unknown id.
 */
export function applyFontChoice(object, fontId, { fonts, fontFaces }) {
  const standard = STANDARD_FONTS.find((font) => font.id === fontId);
  if (standard) {
    applyStandardFont(object, standard);
    return true;
  }
  const font = fonts.find((candidate) => candidate.id === fontId);
  if (!font) return false;
  applyDocumentFont(object, font, fontFaces);
  return true;
}

/** Glyph table (from `collectSourceGlyphs`) -> its matcher. */
const glyphMatchers = new WeakMap();

function glyphMatcherFor(table) {
  if (!glyphMatchers.has(table)) glyphMatchers.set(table, createGlyphMatcher(table));
  return glyphMatchers.get(table);
}

/**
 * Where a text object's font comes from: "document" for a font of the open
 * PDF, "standard" for a standard PDF font (an added plain box, or text set
 * in Helvetica, Times, or Courier), "other" for a font from elsewhere, such
 * as a style pasted from another document. `fontGlyphs` comes from
 * `collectSourceGlyphs`.
 */
export function fontSource(object, fontGlyphs) {
  if (object.fontRawName && fontGlyphs.has(fontIdentityKey(object.fontRawName))) return "document";
  return !object.fontRawName || isStandardFontName(object.fontRawName) ? "standard" : "other";
}

/**
 * The characters of a text object that its font cannot draw, in order of
 * appearance: letters the PDF's copy of a document font has no glyph for, or
 * letters outside the Western set of the standard fonts. The export moves
 * such a block to another font. Empty for fonts from elsewhere, which cannot
 * be judged.
 */
export function missingFontCharacters(object, fontGlyphs) {
  const source = fontSource(object, fontGlyphs);
  if (source === "other") return [];
  const matchGlyphs = source === "document" ? glyphMatcherFor(fontGlyphs.get(fontIdentityKey(object.fontRawName))) : null;
  const missingIn = (text) => {
    const missing = new Set();
    if (matchGlyphs) {
      matchGlyphs(text, (character) => missing.add(character));
    } else {
      for (const character of text) {
        if (!fitsStandardFontEncoding(character)) missing.add(character);
      }
    }
    return [...missing];
  };
  // Export also tries the composed form, for text typed as a letter plus a combining accent.
  const text = String(object.text || "");
  const asTyped = missingIn(text);
  if (!asTyped.length) return asTyped;
  const composed = missingIn(text.normalize("NFC"));
  return composed.length < asTyped.length ? composed : asTyped;
}

/** Text a new text box may take its style from. */
const isStyleSource = (object) => (
  isTextObject(object) && !object.deleted && !object.invisible && !isRotatedText(object) && characterCount(object) > 0
);

function distanceToBox(point, box) {
  const dx = Math.max(box.x - point.x, 0, point.x - (box.x + box.w));
  const dy = Math.max(box.y - point.y, 0, point.y - (box.y + box.h));
  return Math.hypot(dx, dy);
}

const styleKey = (object) => [
  object.fontRawName || object.fontFamily || "",
  Math.round((object.fontSize || 0) * 2) / 2,
  object.fontWeight || 400,
  object.fontStyle || "normal",
  object.color || "",
].join("|");

/** The text whose style carries the most characters, i.e. the body text. */
function dominantText(candidates) {
  const groups = new Map();
  for (const object of candidates) {
    const key = styleKey(object);
    const group = groups.get(key) ?? { characters: 0, longest: object };
    group.characters += characterCount(object);
    if (characterCount(object) > characterCount(group.longest)) group.longest = object;
    groups.set(key, group);
  }
  let best = null;
  for (const group of groups.values()) {
    if (!best || group.characters > best.characters) best = group;
  }
  return best?.longest ?? null;
}

/**
 * The text object a new text box placed at `point` on `pageIndex` should look
 * like: text on the same line as the point (the closest sideways), else the
 * nearest text if any is close by, else the page's body text, else the
 * document's. Null when the document has no usable text.
 */
export function findTextStyleSource(objects, pageIndex, point) {
  const candidates = objects.filter(isStyleSource);
  const onPage = candidates.filter((object) => object.page === pageIndex);

  const closest = (list, limit) => {
    let best = null;
    let bestDistance = limit;
    for (const object of list) {
      const distance = distanceToBox(point, object);
      if (distance <= bestDistance) {
        best = object;
        bestDistance = distance;
      }
    }
    return best;
  };
  // A box started beside a label or at the end of a line belongs to that line,
  // even when the line above or below reaches closer.
  const sameLine = onPage.filter((object) => point.y >= object.y && point.y <= object.y + object.h);
  return closest(sameLine, Infinity)
    ?? closest(onPage, NEAREST_TEXT_DISTANCE)
    ?? dominantText(onPage)
    ?? dominantText(candidates);
}

/**
 * Give a new text box the look of existing text: its font, size, and colour.
 * Spacing quirks of that particular line are not copied; the font's typical
 * values are used instead.
 */
export function copyTextStyle(target, source, { fonts, fontFaces }) {
  target.fontSize = source.fontSize;
  if (source.color) target.color = source.color;

  const font = fonts.find((candidate) => candidate.id === source.fontRawName);
  if (font) {
    applyDocumentFont(target, font, fontFaces);
    if (Number.isFinite(source.textOpacity)) target.textOpacity = source.textOpacity;
  } else if (source.fontRawName) {
    // A font that is not (or no longer) in the document: carry its description over as it is.
    for (const field of ["fontRawName", "fontDisplayName", "fontFamily", "fontCssFamily", "usesEmbeddedFont",
      "fontWeight", "fontStyle", "fontAscent", "fontDescent", "textOpacity"]) {
      if (source[field] !== undefined) target[field] = source[field];
    }
    const baseline = Number.isFinite(source.baselineOffset) && source.fontSize > 0 ? source.baselineOffset / source.fontSize : 0.9;
    target.baselineOffset = target.fontSize * baseline;
    target.textScaleX = 1;
    delete target.letterSpacing;
    target.matchedTextStyle = true;
  } else if (source.fontFamily) {
    target.fontFamily = source.fontFamily;
  }
}
