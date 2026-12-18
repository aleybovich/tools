/** Export the edited document as a sanitized PDF download. */

import { buildSanitizedEditablePdf } from "../lib/export-pdf.js";
import { EDIT_MAP_FILE } from "./constants.js";
import { createLocalFontLoader } from "./local-fonts.js";
import { buildEditMap } from "./pdf/edit-map.js";
import { pdfjsLib } from "./pdf/pdfjs.js";
import { safeFileName } from "./project.js";
import { state } from "./state.js";
import { $, downloadBlob } from "./utils/dom.js";

/** Edit maps from this version on let a flattened export be reopened without OCR. */
const FIRST_EDIT_MAP_VERSION_WITH_FLATTENED_SUPPORT = 2;

/**
 * Bundled Unicode fonts (Latin incl. Vietnamese, Cyrillic, Greek), used as a
 * last resort for text neither the PDF's fonts nor an installed font can draw.
 */
const FALLBACK_FONT_FILES = { sans: "NotoSans", serif: "NotoSerif" };

async function loadFallbackFont({ family, bold, italic }) {
  const style = `${bold ? "Bold" : ""}${italic ? "Italic" : ""}` || "Regular";
  const file = `${FALLBACK_FONT_FILES[family] ?? FALLBACK_FONT_FILES.sans}-${style}.ttf`;
  const response = await fetch(new URL(`../vendor/fonts/${file}`, import.meta.url));
  if (!response.ok) throw new Error(`Fallback font request failed (${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
}

/** Text that was typed or edited can contain characters its PDF font was never given glyphs for. */
const mayNeedNewGlyphs = (object) => !object.deleted && (object.type === "text" || (object.type === "pdfText" && object.modified));

/**
 * A page that is one big image with no recoverable text cannot be exported
 * as editable text: there is nothing to rebuild it from.
 */
function hasUnsupportedFlattenedPage() {
  const editMapCoversFlattenedPages = state.embeddedEditMap
    && state.embeddedEditMap.version >= FIRST_EDIT_MAP_VERSION_WITH_FLATTENED_SUPPORT;
  return state.pages.some((page, pageIndex) => (
    page.hasFullPageImage
    && !editMapCoversFlattenedPages
    && !state.objects.some((object) => object.page === pageIndex && object.type === "pdfText" && !object.deleted)
  ));
}

/**
 * Build and download the exported PDF.
 *
 * Throws with a user-presentable message on failure. Returns the characters
 * (if any) that no available font could draw and that were therefore
 * replaced, and the fonts (`{ from, to }`) that had to be substituted because
 * the PDF's own font lacks characters that were typed.
 */
export async function exportPdf() {
  // PDF-lib and fontkit are UMD builds loaded by classic <script> tags.
  const { PDFLib, fontkit } = globalThis;
  if (!PDFLib || !fontkit) throw new Error("The PDF export libraries did not load");
  if (hasUnsupportedFlattenedPage()) {
    throw new Error("This source is already flattened and needs OCR before editable export");
  }

  // Ask for installed fonts now, while the click that started the export still counts as a user gesture.
  const loadLocalFont = createLocalFontLoader(state.objects.some(mayNeedNewGlyphs));
  let unsupportedCharacters = [];
  let substitutedFonts = [];
  const bytes = await buildSanitizedEditablePdf({
    sourceBytes: state.pdfBytes,
    pdfDocumentProxy: state.pdfDoc,
    pages: state.pages,
    objects: state.objects,
    editMap: buildEditMap(state.objects, state.pages),
    editMapFilename: EDIT_MAP_FILE,
    pdfjsLib,
    PDFLib,
    fontkit,
    title: $("#docName").value || "Edited PDF",
    producer: "Paperwork client-side PDF editor",
    loadLocalFont,
    loadFallbackFont,
    onWarning: (warning) => {
      if (warning.type === "unsupported-characters") unsupportedCharacters = warning.characters;
      if (warning.type === "substituted-fonts") substitutedFonts = warning.substitutions;
    },
  });
  downloadBlob(new Blob([bytes], { type: "application/pdf" }), `${safeFileName()}.pdf`);
  return { unsupportedCharacters, substitutedFonts };
}
