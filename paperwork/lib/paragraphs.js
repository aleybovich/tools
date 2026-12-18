/**
 * Group positioned PDF text runs into logical paragraphs.
 */

import { sourceBounds } from "./geometry.js";
import { normalizedFontKey } from "./fonts.js";

const DEFAULT_PARAGRAPH_OPTIONS = Object.freeze({
  baselineTolerance: 0.3,
  maximumLineGap: 1.85,
  leftEdgeTolerance: 0.45,
  minimumProseCharacters: 18,
});

function baselineOf(object) {
  return (Number(object.sourceY) || Number(object.y) || 0)
    + (Number(object.baselineOffset) || (Number(object.fontSize) || 12) * 0.9);
}

function normalizedColor(color) {
  return String(color || "").replace(/^#/, "").toLowerCase();
}

function fontKeyOf(object) {
  return normalizedFontKey(object.fontRawName || object.fontFamily || "");
}

function typographyMatches(first, second) {
  const maximumSize = Math.max(Number(first.fontSize) || 12, Number(second.fontSize) || 12);
  return Math.abs((Number(first.fontSize) || 12) - (Number(second.fontSize) || 12)) <= maximumSize * 0.08
    && fontKeyOf(first) === fontKeyOf(second)
    && Number(first.fontWeight || 400) === Number(second.fontWeight || 400)
    && String(first.fontStyle || "normal") === String(second.fontStyle || "normal")
    && normalizedColor(first.color) === normalizedColor(second.color)
    && Math.abs((Number(first.textRotation) || 0) - (Number(second.textRotation) || 0)) <= 0.5;
}

function looksLikeProse(text, minimumCharacters) {
  const value = String(text || "").trim();
  const letters = (value.match(/\p{L}/gu) || []).length;
  return value.length >= minimumCharacters && letters >= Math.max(8, value.length * 0.45);
}

function groupObjectsIntoRows(objects, baselineTolerance) {
  const rows = [];
  const ordered = [...objects].sort((first, second) => (
    baselineOf(first) - baselineOf(second) || sourceBounds(first).x - sourceBounds(second).x
  ));

  for (const object of ordered) {
    const baseline = baselineOf(object);
    const fontSize = Number(object.fontSize) || 12;
    const row = rows.findLast((candidate) => (
      Math.abs(candidate.baseline - baseline) <= Math.max(2, fontSize * baselineTolerance)
    ));
    if (!row) {
      rows.push({ baseline, items: [object] });
      continue;
    }
    row.items.push(object);
    row.items.sort((first, second) => sourceBounds(first).x - sourceBounds(second).x);
    row.baseline = row.items.reduce((sum, item) => sum + baselineOf(item), 0) / row.items.length;
  }
  return rows;
}

function canJoinParagraphRows(firstRow, secondRow, options) {
  if (firstRow.items.length !== 1 || secondRow.items.length !== 1) return false;
  const first = firstRow.items[0];
  const second = secondRow.items[0];
  if (!typographyMatches(first, second)) return false;

  const fontSize = Math.max(Number(first.fontSize) || 12, Number(second.fontSize) || 12);
  const baselineGap = secondRow.baseline - firstRow.baseline;
  if (baselineGap < fontSize * 0.8 || baselineGap > fontSize * options.maximumLineGap) return false;

  const firstBounds = sourceBounds(first);
  const secondBounds = sourceBounds(second);
  const leftDifference = Math.abs(firstBounds.x - secondBounds.x);
  if (leftDifference > Math.max(3, fontSize * options.leftEdgeTolerance)) return false;

  const proseLength = Math.max(String(first.text || "").trim().length, String(second.text || "").trim().length);
  if (!looksLikeProse(`${first.text} ${second.text}`, options.minimumProseCharacters)
    || proseLength < options.minimumProseCharacters) return false;

  return true;
}

/**
 * Turn physical PDF line runs into one logical paragraph. PDF text extraction
 * reports each painted line separately, but those line endings are layout—not
 * author-entered paragraph breaks. Keeping one character stream lets the
 * browser place the caret and reflow edits naturally.
 */
export function normalizeGroupedParagraphText(objects) {
  return objects
    .map((object) => String(object?.text || "").trim())
    .filter(Boolean)
    .join(" ")
    .replace(/[\t ]+/g, " ");
}

/** Letter spacing below this fraction of the font size is taken for none (as in detection). */
const MINIMUM_PARAGRAPH_LETTER_SPACING = 0.01;

function mergeParagraphObjects(objects, lineHeight) {
  const first = objects[0];
  const bounds = objects.map(sourceBounds);
  const left = Math.min(...bounds.map((box) => box.x));
  const top = Math.min(...bounds.map((box) => box.y));
  const right = Math.max(...bounds.map((box) => box.x + box.w));
  const bottom = Math.max(...bounds.map((box) => box.y + box.h));
  const totalCharacters = objects.reduce((sum, object) => sum + String(object.text || "").length, 0) || 1;
  const weighted = (key, fallback) => objects.reduce((sum, object) => (
    sum + (Number(object[key]) || fallback) * String(object.text || "").length
  ), 0) / totalCharacters;

  // The paragraph as a whole (once edited) is letter-spaced only if every line
  // is, and by a noticeable amount; untouched lines keep their own spacing.
  const averageSpacing = objects.every((object) => Number(object.letterSpacing))
    ? weighted("letterSpacing", 0)
    : 0;
  const letterSpacing = Math.abs(averageSpacing) >= MINIMUM_PARAGRAPH_LETTER_SPACING ? averageSpacing : undefined;

  return {
    ...first,
    letterSpacing,
    // The gaps of each line stay with that line.
    spaceGaps: undefined,
    x: left,
    y: top,
    w: right - left,
    h: bottom - top,
    text: normalizeGroupedParagraphText(objects),
    sourceX: left,
    sourceY: top,
    sourceW: right - left,
    sourceH: bottom - top,
    baselineOffset: baselineOf(first) - top,
    lineHeight,
    multiline: true,
    textScaleX: weighted("textScaleX", 1),
    textOpacity: weighted("textOpacity", 1),
    paragraphLines: objects.map((object) => ({
      text: object.text,
      ...sourceBounds(object),
      baseline: baselineOf(object),
      ...(Number(object.letterSpacing) ? { letterSpacing: Number(object.letterSpacing) } : {}),
      ...(object.spaceGaps ? { spaceGaps: object.spaceGaps } : {}),
    })),
  };
}

/**
 * Merge adjacent, single-run prose lines into paragraph objects.
 *
 * Multi-cell rows are not merged, which protects tables and ledgers. The
 * returned array preserves all non-text objects and the original page order.
 */
export function groupTextObjectsIntoParagraphs(objects, customOptions = {}) {
  const options = { ...DEFAULT_PARAGRAPH_OPTIONS, ...customOptions };
  const textByPage = new Map();
  const passthrough = [];

  for (const object of objects) {
    if (object?.type !== "pdfText" || object.deleted || Math.abs(Number(object.textRotation) || 0) > 0.5) {
      passthrough.push(object);
      continue;
    }
    const page = Number(object.page) || 0;
    if (!textByPage.has(page)) textByPage.set(page, []);
    textByPage.get(page).push(object);
  }

  const grouped = [];
  for (const pageObjects of textByPage.values()) {
    const rows = groupObjectsIntoRows(pageObjects, options.baselineTolerance);
    for (let index = 0; index < rows.length;) {
      const paragraphRows = [rows[index]];
      let cursor = index + 1;
      while (cursor < rows.length && canJoinParagraphRows(paragraphRows.at(-1), rows[cursor], options)) {
        paragraphRows.push(rows[cursor]);
        cursor += 1;
      }
      if (paragraphRows.length === 1) {
        grouped.push(...paragraphRows[0].items);
      } else {
        const lineGaps = paragraphRows.slice(1).map((row, rowIndex) => row.baseline - paragraphRows[rowIndex].baseline);
        const lineHeight = lineGaps.reduce((sum, value) => sum + value, 0) / lineGaps.length;
        grouped.push(mergeParagraphObjects(paragraphRows.map((row) => row.items[0]), lineHeight));
      }
      index = cursor;
    }
  }

  return [...passthrough, ...grouped].sort((first, second) => (
    (Number(first.page) || 0) - (Number(second.page) || 0)
    || sourceBounds(first).y - sourceBounds(second).y
    || sourceBounds(first).x - sourceBounds(second).x
  ));
}
