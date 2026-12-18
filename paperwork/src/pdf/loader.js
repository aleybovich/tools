/** Opening a PDF: render its pages and detect the editable objects on them. */

import { collectSourceGlyphs } from "../../lib/source-fonts.js";
import { sourceTextWidth } from "../canvas-text.js";
import { collectDocumentFonts } from "../document-fonts.js";
import { RENDER_SCALE } from "../constants.js";
import { notify, state } from "../state.js";
import { $ } from "../utils/dom.js";
import { readEmbeddedEditMap, restoreEditMapObjects, withoutRegionsCoveredBySemanticObjects } from "./edit-map.js";
import { extractFlattenedRegions } from "./flattened-regions.js";
import { extractPaintedElements } from "./painted-elements.js";
import { pdfjsLib } from "./pdfjs.js";
import { extractPageText, inferTextAlignments } from "./text-extraction.js";

/** Thrown for PDFs that need a password, which the editor cannot open. */
export class PasswordProtectedError extends Error {
  constructor() {
    super("Password-protected PDFs are not supported");
    this.name = "PasswordProtectedError";
  }
}

/** Identifies the most recent load so a slower, superseded one can step aside. */
let latestLoad = 0;

/**
 * Build the DOM for one page:
 *   .page-wrap (zoomed layout box) > .page-content (unzoomed, scaled) > canvas + overlay layer
 */
function createPageElements(pageIndex, viewport) {
  const wrap = document.createElement("div");
  const content = document.createElement("div");
  const canvas = document.createElement("canvas");
  const layer = document.createElement("div");

  wrap.className = "page-wrap";
  content.className = "page-content";
  content.style.width = `${viewport.width}px`;
  content.style.height = `${viewport.height}px`;
  canvas.className = "pdf-canvas";
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;
  layer.className = "overlay-layer";
  layer.dataset.page = pageIndex;
  content.append(canvas, layer);
  wrap.append(content);
  return { wrap, canvas };
}

/** Detect everything editable on one rendered page. */
async function detectPageObjects({ page, viewport, canvas, pageIndex, pageSize, editMap, fontFaces }) {
  const painted = await extractPaintedElements(page, canvas, pageIndex);
  const pageObjects = [
    ...painted.objects,
    ...await extractPageText(page, viewport, pageIndex, canvas, fontFaces),
  ];
  // Pages that are one big image (scans) or have nothing detectable fall back
  // to pixel analysis so there is still something to select.
  if (painted.hasFullPageImage || !pageObjects.length) {
    pageObjects.push(...extractFlattenedRegions(canvas, pageIndex));
  }
  const restored = restoreEditMapObjects(editMap, pageObjects, pageIndex, pageSize, { measureText: sourceTextWidth });
  inferTextAlignments(restored);
  return {
    pageObjects: withoutRegionsCoveredBySemanticObjects(restored),
    hasFullPageImage: painted.hasFullPageImage,
  };
}

async function renderAndDetectPage(pdfDoc, pageIndex, editMap, fontFaces) {
  const page = await pdfDoc.getPage(pageIndex + 1);
  const viewport = page.getViewport({ scale: RENDER_SCALE });
  const { wrap, canvas } = createPageElements(pageIndex, viewport);

  await page.render({
    canvasContext: canvas.getContext("2d", { willReadFrequently: true }),
    viewport,
    recordImages: true,
    recordOperations: true,
  }).promise;

  // The viewport already accounts for page rotation and user units, so the
  // exported page keeps the orientation the user sees.
  const pageSize = {
    width: viewport.width,
    height: viewport.height,
    pdfWidth: viewport.width / RENDER_SCALE,
    pdfHeight: viewport.height / RENDER_SCALE,
  };
  const detected = await detectPageObjects({ page, viewport, canvas, pageIndex, pageSize, editMap, fontFaces });
  pageSize.hasFullPageImage = detected.hasFullPageImage;
  return { wrap, pageSize, pageObjects: detected.pageObjects };
}

async function openDocument(bytes) {
  try {
    // PDF.js transfers the buffer it is given to its worker, so hand it a copy.
    return await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
  } catch (error) {
    if (error?.name === "PasswordException") throw new PasswordProtectedError();
    throw error;
  }
}

/**
 * Release a document's worker-side resources. PDF.js does this through the
 * loading task; the document object itself has no method for it.
 */
async function destroyDocument(pdfDoc) {
  try {
    await pdfDoc?.loadingTask?.destroy();
  } catch (error) {
    console.warn("Could not release a PDF document", error);
  }
}

/** The glyphs each font of the document has; only used to warn about missing letters, so failure is harmless. */
async function readFontGlyphs(pdfDoc) {
  try {
    return await collectSourceGlyphs(pdfDoc, pdfjsLib);
  } catch (error) {
    console.warn("Could not read the document's font glyphs", error);
    return new Map();
  }
}

/**
 * Open a PDF from its bytes and make it the current document.
 *
 * Everything is prepared off to the side and swapped in at the end, so a PDF
 * that fails to load leaves the document that was open untouched. Returns
 * null when a newer load replaced this one before it finished.
 */
export async function loadPdf(bytes, name) {
  const loadId = ++latestLoad;
  const pdfBytes = new Uint8Array(bytes);
  const pdfDoc = await openDocument(pdfBytes);

  const pages = [];
  const objects = [];
  const fontFaces = {};
  const wraps = [];
  try {
    const editMap = await readEmbeddedEditMap(pdfDoc);
    for (let pageIndex = 0; pageIndex < pdfDoc.numPages; pageIndex += 1) {
      const { wrap, pageSize, pageObjects } = await renderAndDetectPage(pdfDoc, pageIndex, editMap, fontFaces);
      if (loadId !== latestLoad) {
        await destroyDocument(pdfDoc);
        return null;
      }
      wraps.push(wrap);
      pages.push(pageSize);
      objects.push(...pageObjects);
    }

    const fontGlyphs = await readFontGlyphs(pdfDoc);
    if (loadId !== latestLoad) {
      await destroyDocument(pdfDoc);
      return null;
    }

    const previousDoc = state.pdfDoc;
    Object.assign(state, {
      pdfBytes,
      pdfDoc,
      pages,
      objects,
      fontFaces,
      fonts: collectDocumentFonts(objects),
      fontGlyphs,
      embeddedEditMap: editMap,
      selected: null,
      history: [],
      future: [],
    });
    $("#pages").replaceChildren(...wraps);
    $("#docName").value = name;
    notify({ document: true, objects: true, selection: true, history: true });
    // Release the previous document's worker-side resources.
    destroyDocument(previousDoc);
  } catch (error) {
    destroyDocument(pdfDoc);
    throw error;
  }

  return {
    elementCount: objects.length,
    flattenedRegionCount: objects.filter((object) => object.flattenedRegion).length,
  };
}
