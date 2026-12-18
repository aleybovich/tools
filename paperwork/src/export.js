/** Export the edited document as a sanitized PDF download. */

import { buildSanitizedEditablePdf } from "../lib/export-pdf.js";
import { EDIT_MAP_FILE } from "./constants.js";
import { buildEditMap } from "./pdf/edit-map.js";
import { pdfjsLib } from "./pdf/pdfjs.js";
import { safeFileName } from "./project.js";
import { state } from "./state.js";
import { $, downloadBlob } from "./utils/dom.js";

/** Edit maps from this version on let a flattened export be reopened without OCR. */
const FIRST_EDIT_MAP_VERSION_WITH_FLATTENED_SUPPORT = 2;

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

/** Build and download the exported PDF. Throws with a user-presentable message on failure. */
export async function exportPdf() {
  // PDF-lib and fontkit are UMD builds loaded by classic <script> tags.
  const { PDFLib, fontkit } = globalThis;
  if (!fontkit) throw new Error("The editable font engine did not load");
  if (hasUnsupportedFlattenedPage()) {
    throw new Error("This source is already flattened and needs OCR before editable export");
  }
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
  });
  downloadBlob(new Blob([bytes], { type: "application/pdf" }), `${safeFileName()}.pdf`);
}
