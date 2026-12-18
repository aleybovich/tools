/**
 * The "edit map" is a JSON attachment Paperwork embeds in exported PDFs. It
 * lists the final visible text with the styling details (alignment, opacity,
 * line height, ...) that cannot be recovered from the PDF content alone, so a
 * previously exported file can be reopened and edited again.
 */

import { clamp, rectangleOverlap } from "../../lib/geometry.js";
import { collectVisibleTextObjects } from "../../lib/export-pdf.js";
import { isMultilineTextObject } from "../../lib/text-layout.js";
import {
  EDIT_MAP_FILE,
  EDIT_MAP_SCHEMA,
  EDIT_MAP_VERSION,
  FALLBACK_TEXT_COLOR,
  TEXT_ALIGNMENTS,
} from "../constants.js";
import { uid } from "../utils/id.js";
import { readableFontName } from "./fonts.js";

const SUPPORTED_VERSIONS = [1, 2, 3];
/** Edit maps before this version stored paragraphs with hard line breaks. */
const FIRST_VERSION_WITH_REFLOWED_PARAGRAPHS = 3;
/** How far (editor px) detected text may sit from its saved position and still match. */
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
  const fontSize = clamp(Number(saved.fontSize) || 12, 6, 192);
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

/**
 * Apply an edit map to one page's detected objects.
 *
 * Saved entries that match detected text restore its alignment, opacity, and
 * line metrics in place; entries with no match are returned as new `pdfText`
 * objects for the caller to add.
 */
export function restoreEditMapObjects(editMap, pageObjects, pageIndex, pageSize) {
  if (!editMap || !pageSize) return [];
  return editMap.objects.filter((saved) => saved?.page === pageIndex).flatMap((saved) => {
    const box = { x: Number(saved.x), y: Number(saved.y), w: Number(saved.w), h: Number(saved.h) };
    const { x, y, w, h } = box;
    if (![x, y, w, h].every(Number.isFinite) || w < 1 || h < 1) return [];
    if (x >= pageSize.width || y >= pageSize.height || x + w <= 0 || y + h <= 0) return [];
    if (saved.type !== "text" || typeof saved.text !== "string" || !saved.text.trim()) return [];

    const text = saved.multiline && editMap.version < FIRST_VERSION_WITH_REFLOWED_PARAGRAPHS
      ? saved.text.replace(/\s*[\r\n]+\s*/g, " ")
      : saved.text;
    const detected = pageObjects.find((object) => (
      object.type === "pdfText"
      && !object.flattenedRegion
      && object.text === text
      && Math.abs(object.x - x) <= POSITION_TOLERANCE
      && Math.abs(object.y - y) <= POSITION_TOLERANCE
    ));
    if (!detected) return [textObjectFromSavedEntry(saved, text, pageIndex, box)];

    detected.align = alignmentOr(saved.align, detected.align);
    detected.textOpacity = clamp(Number(saved.textOpacity) || detected.textOpacity || 1, 0.1, 1);
    detected.lineHeight = Number(saved.lineHeight) || detected.lineHeight;
    detected.multiline = Boolean(saved.multiline || detected.multiline);
    detected.restoredFromEditMap = true;
    return [];
  });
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
      x: object.x,
      y: object.y,
      w: object.w,
      h: object.h,
      text: object.text,
      fontSize: object.fontSize,
      color: object.color,
      fontRawName: object.fontRawName,
      fontDisplayName: object.fontDisplayName,
      fontFamily: object.fontFamily,
      fontWeight: object.fontWeight,
      fontStyle: object.fontStyle,
      baselineOffset: object.baselineOffset,
      fontAscent: object.fontAscent,
      fontDescent: object.fontDescent,
      textScaleX: object.textScaleX,
      textOpacity: object.textOpacity,
      textRotation: object.textRotation,
      lineHeight: object.lineHeight,
      multiline: isMultilineTextObject(object),
      align: object.align,
    })),
  };
}
