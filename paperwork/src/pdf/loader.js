/** Opening a PDF: render its pages and detect the editable objects on them. */

import { RENDER_SCALE } from "../constants.js";
import { clearHistory } from "../history.js";
import { notify, state } from "../state.js";
import { $ } from "../utils/dom.js";
import { readEmbeddedEditMap, restoreEditMapObjects, withoutRegionsCoveredBySemanticObjects } from "./edit-map.js";
import { extractFlattenedRegions } from "./flattened-regions.js";
import { extractPaintedElements } from "./painted-elements.js";
import { pdfjsLib } from "./pdfjs.js";
import { extractPageText, inferTextAlignments } from "./text-extraction.js";

function createPageElements(pageIndex, viewport) {
  const wrap = document.createElement("div");
  const canvas = document.createElement("canvas");
  const layer = document.createElement("div");

  wrap.className = "page-wrap";
  wrap.dataset.page = pageIndex;
  wrap.style.width = `${viewport.width}px`;
  wrap.style.height = `${viewport.height}px`;
  canvas.className = "pdf-canvas";
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;
  layer.className = "overlay-layer";
  wrap.append(canvas, layer);
  return { wrap, canvas };
}

/** Detect everything editable on one rendered page. */
async function detectPageObjects(page, viewport, canvas, pageIndex, pageSize) {
  const painted = await extractPaintedElements(page, canvas, pageIndex);
  let pageObjects = [
    ...painted.objects,
    ...await extractPageText(page, viewport, pageIndex, canvas, state.fontFaces),
  ];
  // Pages that are one big image (scans) or have nothing detectable fall back
  // to pixel analysis so there is still something to select.
  if (painted.hasFullPageImage || !pageObjects.length) {
    pageObjects.push(...extractFlattenedRegions(canvas, pageIndex));
  }
  if (state.embeddedEditMap) {
    pageObjects.push(...restoreEditMapObjects(state.embeddedEditMap, pageObjects, pageIndex, pageSize));
    pageObjects = withoutRegionsCoveredBySemanticObjects(pageObjects);
  }
  inferTextAlignments(pageObjects);
  return { pageObjects, hasFullPageImage: painted.hasFullPageImage };
}

async function renderPages() {
  const container = $("#pages");
  container.innerHTML = "";
  state.pages = [];

  for (let pageIndex = 0; pageIndex < state.pdfDoc.numPages; pageIndex += 1) {
    const page = await state.pdfDoc.getPage(pageIndex + 1);
    const viewport = page.getViewport({ scale: RENDER_SCALE });
    const { wrap, canvas } = createPageElements(pageIndex, viewport);
    container.append(wrap);

    await page.render({
      canvasContext: canvas.getContext("2d"),
      viewport,
      recordImages: true,
      recordOperations: true,
    }).promise;

    const pageSize = {
      width: viewport.width,
      height: viewport.height,
      pdfWidth: page.view[2] - page.view[0],
      pdfHeight: page.view[3] - page.view[1],
    };
    state.pages.push(pageSize);

    const { pageObjects, hasFullPageImage } = await detectPageObjects(page, viewport, canvas, pageIndex, pageSize);
    pageSize.hasFullPageImage = hasFullPageImage;
    state.objects.push(...pageObjects);
  }
}

/**
 * Open a PDF from a File, or from raw bytes when reopening a project.
 * Returns a summary of what was detected.
 */
export async function loadPdf(file, bytes) {
  const data = bytes || new Uint8Array(await file.arrayBuffer());
  state.pdfBytes = new Uint8Array(data);
  // PDF.js transfers the buffer it is given to its worker, so hand it a copy.
  state.pdfDoc = await pdfjsLib.getDocument({ data: data.slice() }).promise;
  state.pages = [];
  state.objects = [];
  state.selected = null;
  state.fontFaces = {};
  state.embeddedEditMap = await readEmbeddedEditMap(state.pdfDoc);
  clearHistory();
  $("#docName").value = (file?.name || "Document").replace(/\.pdf$/i, "");
  await renderPages();
  notify({ document: true, objects: true, selection: true, history: true });

  return {
    elementCount: state.objects.length,
    flattenedRegionCount: state.objects.filter((object) => object.flattenedRegion).length,
  };
}
