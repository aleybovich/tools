/**
 * Paperwork PDF Core
 *
 * Framework-free helpers for grouping positioned PDF text into paragraphs and
 * exporting a sanitized PDF whose visible text remains genuine PDF text.
 *
 * Runtime dependencies (PDF.js, PDF-lib, @pdf-lib/fontkit) are injected by the
 * caller, so these modules can be hosted from any static server and unit
 * tested without a browser.
 */

export { clamp, overlapWidth, rectangleOverlap, sourceBounds } from "./geometry.js";
export { cleanPdfFontName, normalizedFontKey } from "./fonts.js";
export { groupTextObjectsIntoParagraphs, normalizeGroupedParagraphText } from "./paragraphs.js";
export { isMultilineTextObject, layoutWrappedText, PLAIN_TEXT_LAYOUT, wrapTextLines } from "./text-layout.js";
export { applyRowCollapse } from "./row-collapse.js";
export {
  buildSanitizedEditablePdf,
  collectVisibleTextObjects,
  isCoveredByLaterOpaqueObject,
} from "./export-pdf.js";
