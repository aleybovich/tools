/**
 * Build a sanitized PDF: every page becomes a text-free raster background with
 * the final visible text, images, covers, and tables drawn on top as native
 * PDF objects.
 */

import { createExportFontResolver, embeddedFontPrograms } from "./export-fonts.js";
import { clamp, rectangleOverlap } from "./geometry.js";
import { applyRowCollapse } from "./row-collapse.js";
import { isMultilineTextObject, layoutWrappedText, PLAIN_TEXT_LAYOUT } from "./text-layout.js";

/** Resolution of the rasterised page backgrounds, relative to 72 dpi. */
const BACKGROUND_SCALE = 2;
/**
 * Text overlapped by an opaque object by more than this share of its area is
 * treated as covered and left out of the export entirely, so nothing hidden
 * stays extractable underneath a cover.
 */
const COVERED_AREA_RATIO = 0.05;
/** Rotations smaller than this (degrees) are treated as upright text. */
const ROTATION_EPSILON = 0.5;

const OPAQUE_TYPES = ["whiteout", "image", "table"];
const IMPORTED_GRAPHIC_TYPES = ["pdfImage", "pdfGraphic"];

const isTextObject = (object) => object.type === "text" || object.type === "pdfText";
const isImportedGraphic = (object) => IMPORTED_GRAPHIC_TYPES.includes(object.type);
const rotationOf = (object) => Number(object.textRotation) || 0;

/** Whether an opaque object later in paint order hides (part of) this object. */
export function isCoveredByLaterOpaqueObject(objects, object) {
  const objectIndex = objects.indexOf(object);
  return objects.some((candidate, candidateIndex) => (
    candidateIndex > objectIndex
    && !candidate.deleted
    && candidate.page === object.page
    && (OPAQUE_TYPES.includes(candidate.type) || (isImportedGraphic(candidate) && candidate.modified))
    && rectangleOverlap(object, candidate) > object.w * object.h * COVERED_AREA_RATIO
  ));
}

/** The text objects that will be visible in the exported PDF. */
export function collectVisibleTextObjects(objects) {
  return objects.filter((object) => (
    !object.deleted
    && isTextObject(object)
    && typeof object.text === "string"
    && object.text.trim()
    && !isCoveredByLaterOpaqueObject(objects, object)
  ));
}

function dataUrlBytes(source) {
  return Uint8Array.from(atob(source.split(",")[1]), (character) => character.charCodeAt(0));
}

async function canvasPngBytes(canvas) {
  if (typeof canvas.toBlob === "function") {
    const blob = await new Promise((resolve) => { canvas.toBlob(resolve, "image/png"); });
    if (blob) return new Uint8Array(await blob.arrayBuffer());
  }
  return dataUrlBytes(canvas.toDataURL("image/png"));
}

function pdfRgb(PDFLib, hex) {
  const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || "");
  const channels = match ? match.slice(1).map((value) => Number.parseInt(value, 16) / 255) : [0.19, 0.23, 0.25];
  return PDFLib.rgb(...channels);
}

/**
 * How a text object is laid out, in editor pixels: matched text sits exactly
 * on its recorded baseline; added text boxes are padded like their on-screen
 * rendering.
 */
function textMetrics(object, matched) {
  if (matched) {
    return {
      paddingX: 0,
      baselineOffset: object.baselineOffset || object.fontSize * 0.9,
      lineHeight: Number(object.lineHeight) || object.fontSize * 1.2,
    };
  }
  return {
    paddingX: PLAIN_TEXT_LAYOUT.paddingX,
    baselineOffset: PLAIN_TEXT_LAYOUT.paddingY + object.fontSize * PLAIN_TEXT_LAYOUT.baseline,
    lineHeight: Number(object.lineHeight) || object.fontSize * PLAIN_TEXT_LAYOUT.lineHeight,
  };
}

/** Draw one line of text under a transform, optionally clipped and/or invisible. */
function drawTextLine(pdfPage, PDFLib, line, { matrix, clip, invisible, y, ...textOptions }) {
  const operators = [PDFLib.pushGraphicsState()];
  if (clip) {
    operators.push(PDFLib.rectangle(clip.x, clip.y, clip.width, clip.height), PDFLib.clip(), PDFLib.endPath());
  }
  operators.push(PDFLib.concatTransformationMatrix(...matrix));
  if (invisible) operators.push(PDFLib.setTextRenderingMode(PDFLib.TextRenderingMode.Invisible));
  pdfPage.pushOperators(...operators);
  pdfPage.drawText(line, { x: 0, y, ...textOptions });
  pdfPage.pushOperators(PDFLib.popGraphicsState());
}

async function drawPdfTextObject(pdfPage, object, scale, resolveFont, PDFLib) {
  const matched = object.type === "pdfText" || Boolean(object.matchedTextStyle);
  const multiline = isMultilineTextObject(object);
  const rotation = rotationOf(object);
  const rotated = Math.abs(rotation) > ROTATION_EPSILON;
  const fontSize = object.fontSize * scale;
  const scaleX = matched && Number.isFinite(object.textScaleX) ? object.textScaleX : 1;
  const metrics = textMetrics(object, matched);
  const padding = metrics.paddingX * scale;
  const lineHeight = metrics.lineHeight * scale;
  const pageHeight = pdfPage.getHeight();

  const { font, text } = await resolveFont(object, String(object.text));
  // Matched single-line text keeps its explicit breaks only; everything else wraps to the box.
  const wraps = !(matched && !multiline) && !rotated;
  const lines = wraps
    ? layoutWrappedText(
      object,
      text,
      Math.max(1, object.w * scale - padding * 2) / scaleX,
      (value) => font.widthOfTextAtSize(value, fontSize),
    )
    : text.split("\n");

  const textOptions = {
    size: fontSize,
    font,
    color: pdfRgb(PDFLib, object.color),
    opacity: matched ? clamp(Number(object.textOpacity) || 1, 0.1, 1) : 1,
    // Text that was invisible in the source (an OCR layer) stays that way until it is edited.
    invisible: Boolean(object.invisible) && !object.modified,
  };
  const firstBaseline = pageHeight - (object.y + metrics.baselineOffset) * scale;

  if (rotated) {
    // Editor angles are clockwise with y pointing down; PDF angles are counter-clockwise with y up.
    const angle = -rotation * Math.PI / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const matrix = [cos * scaleX, sin * scaleX, -sin, cos, object.x * scale, firstBaseline];
    lines.forEach((line, index) => {
      if (line) drawTextLine(pdfPage, PDFLib, line, { ...textOptions, matrix, y: -index * lineHeight });
    });
    return;
  }

  // Clip sideways only: the export font can wrap a line later than the editor
  // did, and overflowing the box is better than silently losing that text.
  const clipPadding = object.type === "pdfText" ? 4 * scale : 0;
  const clip = {
    x: object.x * scale - clipPadding,
    y: 0,
    width: object.w * scale + clipPadding * 2,
    height: pageHeight,
  };
  for (const [index, line] of lines.entries()) {
    if (!line) continue;
    const measured = font.widthOfTextAtSize(line, fontSize) * scaleX;
    let x = object.x * scale + padding;
    if (object.align === "center") x = object.x * scale + (object.w * scale - measured) / 2;
    if (object.align === "right") x = (object.x + object.w) * scale - measured - padding;
    drawTextLine(pdfPage, PDFLib, line, {
      ...textOptions,
      clip,
      matrix: [scaleX, 0, 0, 1, x, 0],
      y: firstBaseline - index * lineHeight,
    });
  }
}

/** Embeds each distinct image once per export. */
function createImageEmbedder(output) {
  const embedded = new Map();
  return (source) => {
    if (!embedded.has(source)) {
      const format = /^data:image\/(png|jpe?g)[;,]/i.exec(source)?.[1].toLowerCase();
      if (!format) throw new Error("An image is in a format that cannot be exported; use PNG or JPEG");
      const bytes = dataUrlBytes(source);
      embedded.set(source, format === "png" ? output.embedPng(bytes) : output.embedJpg(bytes));
    }
    return embedded.get(source);
  };
}

async function drawPdfImageObject(pdfPage, object, scale, embedImage) {
  const image = await embedImage(object.src);
  let x = object.x * scale;
  let y = pdfPage.getHeight() - (object.y + object.h) * scale;
  let width = object.w * scale;
  let height = object.h * scale;
  if (object.type === "image") {
    // Added images keep their aspect ratio inside the box, as in the editor.
    const ratio = Math.min(width / image.width, height / image.height);
    const drawWidth = image.width * ratio;
    const drawHeight = image.height * ratio;
    x += (width - drawWidth) / 2;
    y += (height - drawHeight) / 2;
    width = drawWidth;
    height = drawHeight;
  }
  pdfPage.drawImage(image, { x, y, width, height });
}

async function drawPdfTableObject(pdfPage, object, scale, resolveFont, PDFLib) {
  if (!object.cells?.length || !object.cells[0]?.length) return;
  const rows = object.cells.length;
  const columns = object.cells[0].length;
  const x = object.x * scale;
  const y = pdfPage.getHeight() - (object.y + object.h) * scale;
  const width = object.w * scale;
  const height = object.h * scale;
  const rowHeight = height / rows;
  const columnWidth = width / columns;
  const line = { thickness: 0.7 * scale, color: PDFLib.rgb(0.19, 0.22, 0.29) };
  const fontSize = Math.min(10 * scale, rowHeight * 0.42);

  pdfPage.drawRectangle({ x, y, width, height, color: PDFLib.rgb(1, 1, 1) });
  for (let row = 0; row <= rows; row += 1) {
    const lineY = y + row * rowHeight;
    pdfPage.drawLine({ start: { x, y: lineY }, end: { x: x + width, y: lineY }, ...line });
  }
  for (let column = 0; column <= columns; column += 1) {
    const lineX = x + column * columnWidth;
    pdfPage.drawLine({ start: { x: lineX, y }, end: { x: lineX, y: y + height }, ...line });
  }

  for (let rowIndex = 0; rowIndex < rows; rowIndex += 1) {
    for (let columnIndex = 0; columnIndex < columns; columnIndex += 1) {
      const cellText = String(object.cells[rowIndex][columnIndex] || "");
      if (!cellText.trim()) continue;
      // The first row is the header and is set in bold.
      const style = { fontFamily: "Helvetica", fontWeight: rowIndex === 0 ? 700 : 400 };
      const { font, text } = await resolveFont(style, cellText);
      pdfPage.drawText(text, {
        x: x + columnIndex * columnWidth + 4 * scale,
        y: y + height - (rowIndex + 1) * rowHeight + (rowHeight - fontSize) / 2 + fontSize * 0.15,
        size: fontSize,
        font,
        color: PDFLib.rgb(0.08, 0.1, 0.15),
        maxWidth: Math.max(1, columnWidth - 8 * scale),
      });
    }
  }
}

/** Paint over where an imported image or graphic originally was. */
function coverImportedSource(context, object, scale) {
  const padding = 2 * scale;
  context.fillStyle = "#ffffff";
  context.fillRect(
    object.sourceX * scale - padding,
    object.sourceY * scale - padding,
    object.sourceW * scale + padding * 2,
    object.sourceH * scale + padding * 2,
  );
}

/**
 * Apply the edits that affect the raster background: collapsed table rows,
 * and covers for imported graphics that were moved, replaced, or removed.
 */
function prepareSanitizedBackground(context, pageObjects, scale, createCanvas) {
  for (const object of pageObjects) {
    if (object.type === "rowCollapse") applyRowCollapse(context, object, scale, createCanvas);
  }
  for (const object of pageObjects) {
    if (isImportedGraphic(object) && (object.modified || object.deleted)) coverImportedSource(context, object, scale);
  }
}

/** Draw a page's objects, in paint order, as native PDF content. */
async function drawNativeEditorObjects({ pdfPage, pageObjects, objects, scale, resolveFont, embedImage, PDFLib }) {
  for (const object of pageObjects) {
    if (object.deleted || object.type === "rowCollapse") continue;
    if (isTextObject(object)) {
      if (!String(object.text ?? "").trim() || isCoveredByLaterOpaqueObject(objects, object)) continue;
      await drawPdfTextObject(pdfPage, object, scale, resolveFont, PDFLib);
    } else if (object.type === "whiteout") {
      pdfPage.drawRectangle({
        x: object.x * scale,
        y: pdfPage.getHeight() - (object.y + object.h) * scale,
        width: object.w * scale,
        height: object.h * scale,
        color: pdfRgb(PDFLib, object.color || "#ffffff"),
      });
    } else if (object.type === "image" || (isImportedGraphic(object) && object.modified)) {
      await drawPdfImageObject(pdfPage, object, scale, embedImage);
    } else if (object.type === "table") {
      await drawPdfTableObject(pdfPage, object, scale, resolveFont, PDFLib);
    }
  }
}

/** Render a source page without its text, at background resolution. */
async function renderTextFreePage(sourcePage, pdfjsLib, createCanvas) {
  const { OPS } = pdfjsLib;
  const textOperations = new Set([
    OPS.showText,
    OPS.showSpacedText,
    OPS.nextLineShowText,
    OPS.nextLineSetSpacingShowText,
  ]);
  const viewport = sourcePage.getViewport({ scale: BACKGROUND_SCALE });
  const operatorList = await sourcePage.getOperatorList();
  const canvas = createCanvas();
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const context = canvas.getContext("2d");
  await sourcePage.render({
    canvasContext: context,
    viewport,
    operationsFilter: (index) => !textOperations.has(operatorList.fnArray[index]),
  }).promise;
  return { canvas, context };
}

/** Font programs embedded in the source, or none if PDF-lib cannot parse the file. */
async function loadSourceFontPrograms(sourceBytes, PDFLib) {
  try {
    const source = await PDFLib.PDFDocument.load(sourceBytes, { updateMetadata: false });
    return embeddedFontPrograms(source, PDFLib);
  } catch (error) {
    // PDF.js opens files PDF-lib rejects; export still works, just without the original fonts.
    console.warn("Source fonts cannot be reused for export", error);
    return new Map();
  }
}

/**
 * Build a new, non-incremental PDF.
 *
 * Original text-paint operators are omitted from the background. Final visible
 * text is then embedded as real PDF text, reusing source font programs when
 * possible. The function returns Uint8Array PDF bytes and performs no download.
 *
 * `pages` gives each page's size in editor pixels (`width`, `height`) and PDF
 * points (`pdfWidth`, `pdfHeight`); object coordinates are in editor pixels.
 * `loadFallbackFont(variant)` may supply a Unicode font ("regular" or "bold")
 * for text the source fonts and Helvetica cannot draw. `onWarning` is called
 * with `{ type: "unsupported-characters", characters }` when characters had
 * to be replaced.
 */
export async function buildSanitizedEditablePdf({
  sourceBytes,
  pdfDocumentProxy,
  pages,
  objects,
  editMap,
  pdfjsLib,
  PDFLib,
  fontkit,
  title = "Edited PDF",
  producer = "Paperwork PDF Core",
  editMapFilename = "paperwork-edit-map.json",
  createCanvas = () => document.createElement("canvas"),
  loadFallbackFont = null,
  onProgress = null,
  onWarning = null,
}) {
  if (!sourceBytes || !pdfDocumentProxy || !pages?.length) throw new Error("A loaded source PDF is required");
  if (!pdfjsLib?.OPS || !PDFLib?.PDFDocument || !fontkit) throw new Error("PDF.js, PDF-lib, and fontkit are required");

  const output = await PDFLib.PDFDocument.create();
  output.registerFontkit(fontkit);
  output.setTitle(title);
  output.setProducer(producer);
  const resolveFont = createExportFontResolver({
    output,
    programs: await loadSourceFontPrograms(sourceBytes, PDFLib),
    PDFLib,
    loadFallbackFont,
    onWarning,
  });
  const embedImage = createImageEmbedder(output);

  for (let pageIndex = 0; pageIndex < pdfDocumentProxy.numPages; pageIndex += 1) {
    onProgress?.({ pageIndex, pageCount: pdfDocumentProxy.numPages });
    const pageSize = pages[pageIndex];
    const pageObjects = objects.filter((object) => object.page === pageIndex);
    const sourcePage = await pdfDocumentProxy.getPage(pageIndex + 1);

    const { canvas, context } = await renderTextFreePage(sourcePage, pdfjsLib, createCanvas);
    prepareSanitizedBackground(context, pageObjects, canvas.width / pageSize.width, createCanvas);
    const background = await output.embedPng(await canvasPngBytes(canvas));
    // Release the bitmap now rather than whenever the canvas is collected.
    canvas.width = 0;
    canvas.height = 0;

    const pdfPage = output.addPage([pageSize.pdfWidth, pageSize.pdfHeight]);
    pdfPage.drawImage(background, { x: 0, y: 0, width: pdfPage.getWidth(), height: pdfPage.getHeight() });
    await drawNativeEditorObjects({
      pdfPage,
      pageObjects,
      objects,
      scale: pdfPage.getWidth() / pageSize.width,
      resolveFont,
      embedImage,
      PDFLib,
    });
  }

  if (editMap) {
    await output.attach(new TextEncoder().encode(JSON.stringify(editMap)), editMapFilename, {
      mimeType: "application/json",
      description: "Editor map containing final visible text only",
      creationDate: new Date(),
      modificationDate: new Date(),
    });
  }
  return output.save();
}
