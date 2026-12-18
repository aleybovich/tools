/**
 * The "edit map" is a JSON attachment Paperwork embeds in exported PDFs. It
 * lists the final visible text with the styling details (alignment, opacity,
 * line height, ...) that cannot be recovered from the PDF content alone, so a
 * previously exported file can be reopened and edited again.
 */

import { clamp, rectangleOverlap } from "../../lib/geometry.js";
import { collectVisibleTextObjects } from "../../lib/export-pdf.js";
import { isMultilineTextObject, PLAIN_TEXT_LAYOUT } from "../../lib/text-layout.js";
import {
  EDIT_MAP_FILE,
  EDIT_MAP_SCHEMA,
  EDIT_MAP_VERSION,
  FALLBACK_TEXT_COLOR,
  FONT_SIZE_MAX,
  TEXT_ALIGNMENTS,
} from "../constants.js";
import { usesMatchedStyle } from "../object-types.js";
import { uid } from "../utils/id.js";
import { readableFontName } from "./fonts.js";

const SUPPORTED_VERSIONS = [1, 2, 3];
/** Edit maps before this version stored paragraphs with hard line breaks. */
const FIRST_VERSION_WITH_REFLOWED_PARAGRAPHS = 3;
/** Slack (editor px) when testing whether detected text lies inside a saved box. */
const POSITION_TOLERANCE = 3;

/** Read and validate the edit map attached to a PDF.js document, or return null. */
export async function readEmbeddedEditMap(pdfDoc) {
  try {
    const attachments = await pdfDoc.getAttachments();
    const entries = attachments instanceof Map
      ? [...attachments.entries()]
      : Object.entries(attachments || {});
    const match = entries.find(([key, attachment]) => (
      key === EDIT_MAP_FILE || attachment?.filename === EDIT_MAP_FILE
    ));
    if (!match) return null;
    let content = match[1]?.content;
    if (!content && typeof pdfDoc.getAttachmentContent === "function") {
      content = await pdfDoc.getAttachmentContent(match[0]);
    }
    if (!content) return null;
    const parsed = JSON.parse(new TextDecoder().decode(content));
    if (
      parsed?.schema !== EDIT_MAP_SCHEMA
      || !SUPPORTED_VERSIONS.includes(parsed?.version)
      || !Array.isArray(parsed.objects)
    ) {
      return null;
    }
    return parsed;
  } catch (error) {
    console.warn("Ignoring invalid embedded edit map", error);
    return null;
  }
}

const alignmentOr = (value, fallback) => (TEXT_ALIGNMENTS.includes(value) ? value : fallback);

/** Build a `pdfText` object from an edit-map entry that was not detected on the page. */
function textObjectFromSavedEntry(saved, text, pageIndex, box) {
  const fontSize = clamp(Number(saved.fontSize) || 12, 1, FONT_SIZE_MAX);
  const rawName = saved.fontRawName || saved.fontFamily || "Arial";
  return {
    id: uid(),
    type: "pdfText",
    page: pageIndex,
    ...box,
    text,
    fontSize,
    color: /^#[0-9a-f]{6}$/i.test(saved.color) ? saved.color : FALLBACK_TEXT_COLOR,
    fontRawName: String(rawName),
    fontDisplayName: String(saved.fontDisplayName || readableFontName(rawName)),
    fontFamily: String(saved.fontFamily || "Arial"),
    fontCssFamily: null,
    fontWeight: Number(saved.fontWeight) >= 600 ? 700 : 400,
    fontStyle: saved.fontStyle === "italic" ? "italic" : "normal",
    usesEmbeddedFont: false,
    baselineOffset: Number(saved.baselineOffset) || fontSize * 0.9,
    fontAscent: Number(saved.fontAscent) || 0.9,
    fontDescent: Number(saved.fontDescent) || 0.2,
    textScaleX: clamp(Number(saved.textScaleX) || 1, 0.25, 4),
    ...(Number(saved.letterSpacing) ? { letterSpacing: clamp(Number(saved.letterSpacing), -0.2, 2) } : {}),
    textOpacity: clamp(Number(saved.textOpacity) || 1, 0.1, 1),
    textRotation: Number(saved.textRotation) || 0,
    lineHeight: Number(saved.lineHeight) || fontSize * 1.2,
    multiline: Boolean(saved.multiline || /[\r\n]/.test(text)),
    align: alignmentOr(saved.align, "left"),
    modified: false,
    sourceX: box.x,
    sourceY: box.y,
    sourceW: box.w,
    sourceH: box.h,
    restoredFromEditMap: true,
  };
}

// Texts are compared composed: the export can draw text the source had
// decomposed (a letter and its combining accents) as composed letters. They
// are also compared without invisible characters (the accent mark among them):
// a font other than the source's draws none of them, so the text found in the
// export can lack what was saved.
const comparable = (text) => String(text).normalize("NFC").replace(/[\p{Cf}\u034f]/gu, "");
const normalizeWhitespace = (text) => comparable(text).replace(/\s+/g, " ").trim();
const withoutWhitespace = (text) => comparable(text).replace(/\s+/g, "");

function centerIsInside(object, box) {
  const centerX = object.x + object.w / 2;
  const centerY = object.y + object.h / 2;
  return centerX >= box.x - POSITION_TOLERANCE
    && centerX <= box.x + box.w + POSITION_TOLERANCE
    && centerY >= box.y - POSITION_TOLERANCE
    && centerY <= box.y + box.h + POSITION_TOLERANCE;
}

/** Whether the centre of `box` lies inside `object`'s box. */
function boxCenterIsInside(box, object) {
  return centerIsInside({ x: box.x, y: box.y, w: box.w, h: box.h }, object);
}

const isInvisible = (character) => /[\p{Cf}\u034f]/u.test(character);

/**
 * The characters of `detected` with the whitespace of `saved`, whose other
 * characters are the same but for invisible ones (both composed).
 */
function withSavedSpacing(detected, saved) {
  const characters = [...detected].filter((character) => !/\s/u.test(character));
  let index = 0;
  let result = "";
  for (const character of saved) {
    if (/\s/u.test(character)) {
      result += character;
    } else if (!isInvisible(character)) {
      while (index < characters.length && isInvisible(characters[index])) result += characters[index++];
      if (index < characters.length) result += characters[index++];
    }
  }
  return result + characters.slice(index).join("");
}

/**
 * Give a detected run the spaces of its saved text, which detection lost.
 * Its lines keep their source breaks, now with the spaces in them, and the
 * horizontal scaling measured on the text without them is corrected where
 * `measureText(object, text)` can tell by how much. The run keeps its own
 * characters otherwise: the export may have drawn the saved text in a font
 * that leaves out invisible ones.
 */
function adoptSavedSpacing(object, savedText, measureText) {
  const text = withSavedSpacing(object.text.normalize("NFC"), savedText.normalize("NFC"));
  const before = measureText?.(object, object.text);
  const after = measureText?.(object, text);
  if (before > 0 && after > 0) object.textScaleX = clamp((object.textScaleX || 1) * before / after, 0.25, 4);
  if (Array.isArray(object.paragraphLines)) {
    const characters = [...text];
    let index = 0;
    const lines = object.paragraphLines.map((line) => {
      let letters = withoutWhitespace(line.text).length;
      let lineText = "";
      while (index < characters.length && /\s/u.test(characters[index])) index += 1;
      while (index < characters.length && letters > 0) {
        if (!/\s/u.test(characters[index]) && !isInvisible(characters[index])) letters -= 1;
        lineText += characters[index];
        index += 1;
      }
      const kept = { ...line, text: lineText };
      delete kept.spaceGaps;
      return letters === 0 ? kept : null;
    });
    if (lines.every(Boolean) && !characters.slice(index).join("").trim()) object.paragraphLines = lines;
    else delete object.paragraphLines;
  }
  object.text = text;
  delete object.spaceGaps;
}

/** A saved entry restored in the font detection found for `detected`, so it still renders in the PDF's own font. */
function restoredInFontOf(entry, pageIndex, detected) {
  const object = textObjectFromSavedEntry(entry.saved, entry.text, pageIndex, entry.box);
  const { fontRawName, fontDisplayName, fontFamily, fontCssFamily, usesEmbeddedFont } = detected;
  return Object.assign(object, { fontRawName, fontDisplayName, fontFamily, fontCssFamily, usesEmbeddedFont });
}

/** Validate one edit-map entry for a page, or return null when it is unusable. */
function readSavedEntry(saved, editMap, pageIndex, pageSize) {
  if (saved?.page !== pageIndex || saved.type !== "text") return null;
  if (typeof saved.text !== "string" || !saved.text.trim()) return null;
  const box = { x: Number(saved.x), y: Number(saved.y), w: Number(saved.w), h: Number(saved.h) };
  const { x, y, w, h } = box;
  if (![x, y, w, h].every(Number.isFinite) || w < 1 || h < 1) return null;
  if (x >= pageSize.width || y >= pageSize.height || x + w <= 0 || y + h <= 0) return null;
  const text = saved.multiline && editMap.version < FIRST_VERSION_WITH_REFLOWED_PARAGRAPHS
    ? saved.text.replace(/\s*[\r\n]+\s*/g, " ")
    : saved.text;
  return { saved, box, text, normalizedText: normalizeWhitespace(text) };
}

/** Copy the styling that detection cannot recover from a saved entry onto a detected run. */
function applySavedStyle(detected, { saved, box }) {
  detected.align = alignmentOr(saved.align, detected.align);
  detected.textOpacity = clamp(Number(saved.textOpacity) || detected.textOpacity || 1, 0.1, 1);
  detected.lineHeight = Number(saved.lineHeight) || detected.lineHeight;
  detected.restoredFromEditMap = true;
  if (saved.multiline && !detected.multiline) {
    // A wrapping box whose text happens to fit on one line: keep the box it wraps in.
    Object.assign(detected, box, { sourceX: box.x, sourceY: box.y, sourceW: box.w, sourceH: box.h });
    if (Number(saved.baselineOffset) > 0) detected.baselineOffset = Number(saved.baselineOffset);
    detected.multiline = true;
  }
}

/**
 * Apply an edit map to one page's detected objects and return the resulting
 * object list.
 *
 * Each saved entry describes one piece of visible text. Where detection found
 * the same text as a single run, the run is kept and only gains the saved
 * styling. Where the entry was drawn as several runs (wrapped text), those
 * runs are replaced by one restored paragraph. Entries detection could not
 * find at all are restored as new objects.
 */
export function restoreEditMapObjects(editMap, pageObjects, pageIndex, pageSize, { measureText } = {}) {
  if (!editMap) return pageObjects;
  const entries = editMap.objects
    .map((saved) => readSavedEntry(saved, editMap, pageIndex, pageSize))
    .filter(Boolean);
  const detectedText = pageObjects.filter((object) => object.type === "pdfText" && !object.flattenedRegion);
  const claimed = new Set();
  const replaced = new Set();
  const restored = [];

  // First give every entry the chance to claim its exact single-run match, so
  // a large box cannot swallow a neighbour that has an entry of its own.
  const unmatched = entries.filter((entry) => {
    const candidates = detectedText.filter((object) => !claimed.has(object) && centerIsInside(object, entry.box));
    // Detection can lose the spaces of tightly set text; the saved text has them.
    const match = candidates.find((object) => normalizeWhitespace(object.text) === entry.normalizedText)
      ?? candidates.find((object) => withoutWhitespace(object.text) === withoutWhitespace(entry.text));
    if (!match) return true;
    claimed.add(match);
    if (normalizeWhitespace(match.text) !== entry.normalizedText) adoptSavedSpacing(match, entry.text, measureText);
    applySavedStyle(match, entry);
    return false;
  });

  // Detection may read text drawn as several pieces as one run (pieces of
  // one line in one font, in a file that does not keep them apart). A piece
  // such a run contains (spaces aside: detection can lose them) is there
  // already and must not be restored a second time; but where the run is made of saved pieces and nothing else, the
  // pieces come back instead, each with its own colour and style.
  const piecesOf = new Map();
  for (const entry of unmatched) {
    const container = detectedText.find((object) => (
      !claimed.has(object)
      && withoutWhitespace(object.text).length > withoutWhitespace(entry.text).length
      && withoutWhitespace(object.text).includes(withoutWhitespace(entry.text))
      && boxCenterIsInside(entry.box, object)
    ));
    if (!container) continue;
    if (!piecesOf.has(container)) piecesOf.set(container, []);
    piecesOf.get(container).push(entry);
  }
  const contained = new Set();
  for (const [container, pieces] of piecesOf) {
    pieces.forEach((entry) => contained.add(entry));
    const inOrder = [...pieces].sort((first, second) => first.box.x - second.box.x);
    if (withoutWhitespace(inOrder.map((entry) => entry.text).join("")) !== withoutWhitespace(container.text)) continue;
    claimed.add(container);
    replaced.add(container);
    for (const entry of inOrder) restored.push(restoredInFontOf(entry, pageIndex, container));
  }

  for (const entry of unmatched) {
    if (contained.has(entry)) continue;
    const lines = detectedText.filter((object) => (
      !claimed.has(object)
      && centerIsInside(object, entry.box)
      && normalizeWhitespace(object.text)
      && entry.normalizedText.includes(normalizeWhitespace(object.text))
    ));
    const object = lines.length
      ? restoredInFontOf(entry, pageIndex, lines[0])
      : textObjectFromSavedEntry(entry.saved, entry.text, pageIndex, entry.box);
    for (const line of lines) {
      claimed.add(line);
      replaced.add(line);
    }
    restored.push(object);
  }

  return [...pageObjects.filter((object) => !replaced.has(object)), ...restored];
}

/**
 * Drop pixel-detected ("flattened") regions that overlap real text, images,
 * or vector graphics: the semantic object is the better handle for the same
 * content.
 */
export function withoutRegionsCoveredBySemanticObjects(pageObjects) {
  const semanticObjects = pageObjects.filter((object) => (
    !object.flattenedRegion && ["pdfText", "pdfImage", "pdfGraphic"].includes(object.type)
  ));
  if (!semanticObjects.length) return pageObjects;
  return pageObjects.filter((object) => {
    if (!object.flattenedRegion) return true;
    return !semanticObjects.some((semantic) => {
      const overlap = rectangleOverlap(object, semantic, 3);
      return overlap >= Math.min(object.w * object.h, semantic.w * semantic.h) * 0.3;
    });
  });
}

/**
 * The box and metrics a text object is actually drawn with, in the terms used
 * for PDF text (no padding, explicit baseline). Text boxes added in the
 * editor are padded and wrap to their width, so they are described as the
 * equivalent wrapping paragraph.
 */
function drawnTextGeometry(object) {
  if (usesMatchedStyle(object)) {
    return {
      x: object.x,
      y: object.y,
      w: object.w,
      h: object.h,
      baselineOffset: object.baselineOffset,
      lineHeight: object.lineHeight,
      multiline: isMultilineTextObject(object),
    };
  }
  const { paddingX, paddingY, baseline, lineHeight } = PLAIN_TEXT_LAYOUT;
  const baselineOffset = object.fontSize * 0.9;
  const y = object.y + paddingY + object.fontSize * baseline - baselineOffset;
  return {
    x: object.x + paddingX,
    y,
    w: Math.max(1, object.w - paddingX * 2),
    h: Math.max(1, object.y + object.h - y),
    baselineOffset,
    lineHeight: object.fontSize * lineHeight,
    multiline: true,
  };
}

/**
 * Describe the final visible text for embedding in an exported PDF. Only
 * text that survives export is included, so removed content never leaks
 * through the attachment.
 */
export function buildEditMap(objects, pages) {
  return {
    schema: EDIT_MAP_SCHEMA,
    version: EDIT_MAP_VERSION,
    coordinateSpace: "editor-css-pixels",
    pages: pages.map(({ width, height }) => ({ width, height })),
    objects: collectVisibleTextObjects(objects).map((object) => ({
      type: "text",
      page: object.page,
      ...drawnTextGeometry(object),
      text: object.text,
      fontSize: object.fontSize,
      color: object.color,
      fontRawName: object.fontRawName,
      fontDisplayName: object.fontDisplayName,
      fontFamily: object.fontFamily,
      fontWeight: object.fontWeight,
      fontStyle: object.fontStyle,
      fontAscent: object.fontAscent,
      fontDescent: object.fontDescent,
      textScaleX: object.textScaleX,
      letterSpacing: object.letterSpacing,
      textOpacity: object.textOpacity,
      textRotation: object.textRotation,
      align: object.align,
    })),
  };
}
