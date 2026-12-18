/**
 * Build a sanitized PDF: every page becomes a text-free raster background with
 * the final visible text, images, covers, and tables drawn on top as native
 * PDF objects.
 */

import { createExportFontResolver } from "./export-fonts.js";
import { clamp, rectangleOverlap } from "./geometry.js";
import { applyRowCollapse } from "./row-collapse.js";
import { collectSourceGlyphs, readSourceFonts } from "./source-fonts.js";
import { isMultilineTextObject, layoutWrappedText, PLAIN_TEXT_LAYOUT, wrapTextLines } from "./text-layout.js";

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
/**
 * A single line that comes out wider than its box (the export font can be
 * wider than the one the editor measured with) is condensed to fit, but
 * never below this share of its natural width.
 */
const MINIMUM_LINE_CONDENSING = 0.8;
/** Overshoot of the box width that is not worth condensing for. */
const LINE_FIT_TOLERANCE = 1.01;
/** Limits of the horizontal scaling that fits a line to the width it had in the source or the editor. */
const MINIMUM_LINE_SCALE = 0.5;
const MAXIMUM_LINE_SCALE = 2;
/** Most extra space, as a multiple of the font size, a word gap takes on before the letters are stretched. */
const MAXIMUM_EXTRA_WORD_GAP = 1.5;
/** Width of the smallest box detection gives a text run, in editor pixels. */
const SMALLEST_DETECTED_WIDTH = 4;
/** Limits of the letter spacing taken over from the source, as a multiple of the font size. */
const MINIMUM_LETTER_SPACING = -0.2;
const MAXIMUM_LETTER_SPACING = 2;
/** Line pitch of wrapped table-cell text, as a multiple of the font size. */
const TABLE_LINE_HEIGHT = 1.16;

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

/**
 * Draw one line of text under a transform, optionally invisible. The line
 * is marked content of its own: without that, a reader (PDF.js among them)
 * reads text objects side by side on a line as one run, so pieces of a line
 * in different colours would come back as one piece in one colour.
 */
function drawTextLine(pdfPage, PDFLib, line, { font, matrix, invisible, y, ...textOptions }) {
  const { PDFOperator, PDFOperatorNames, PDFName } = PDFLib;
  const operators = [
    PDFOperator.of(PDFOperatorNames.BeginMarkedContent, [PDFName.of("Span")]),
    PDFLib.pushGraphicsState(),
    PDFLib.concatTransformationMatrix(...matrix),
  ];
  if (invisible) operators.push(PDFLib.setTextRenderingMode(PDFLib.TextRenderingMode.Invisible));
  pdfPage.pushOperators(...operators);
  font.drawText(pdfPage, line, { x: 0, y, ...textOptions });
  pdfPage.pushOperators(PDFLib.popGraphicsState(), PDFOperator.of(PDFOperatorNames.EndMarkedContent));
}

/**
 * Where each line of matched text has to end up, in editor pixels: its
 * `width` and, for lines that have not moved, the `x` and `baseline` they
 * have in the source.
 *
 * `textScaleX` cannot simply be applied to the export font: it relates the
 * line's width to the font the *editor* measured it in, which is often a
 * different font with different letter widths. So the width itself is the
 * target. Untouched text takes it from the source. Text that was edited,
 * moved, or restyled takes the width the editor shows (`measureEditorText`
 * gives the unscaled width of a line in the editor's font). An entry is null
 * where the width is not known; that line falls back to `textScaleX`.
 */
function lineTargets(object, lines, { multiline, scaleX, measureEditorText }) {
  if (object.type === "pdfText" && !object.modified) {
    // Detection gives no box less than 4px wide: a narrower run has no width to fit to.
    if (!multiline && lines.length === 1 && object.sourceW > SMALLEST_DETECTED_WIDTH) {
      return [{ width: object.sourceW, spaceGaps: object.spaceGaps }];
    }
    const sourceLines = (object.paragraphLines || []).filter((line) => String(line?.text || "").trim());
    const keepsSourceLines = sourceLines.length === lines.length
      && sourceLines.every((line, index) => (
        String(line.text).trim().normalize("NFC") === lines[index].normalize("NFC") && line.w > 0
      ));
    if (keepsSourceLines) {
      return sourceLines.map((line) => ({
        width: line.w,
        // Lines of one paragraph can be spaced differently. A line without a
        // value of its own (saved by an older version) takes the paragraph's.
        ...(Number(line.letterSpacing) ? { letterSpacing: Number(line.letterSpacing) } : {}),
        spaceGaps: line.spaceGaps,
        ...(Number.isFinite(line.x) && Number.isFinite(line.baseline) ? { x: line.x, baseline: line.baseline } : {}),
      }));
    }
  }
  return lines.map((line) => {
    const width = measureEditorText ? measureEditorText(object, line) * scaleX : NaN;
    return width > 0 ? { width } : null;
  });
}

/**
 * An untouched line cut where the source left a gap between words without
 * painting a space (`spaceGaps`: per run of whitespace in the line, the gap
 * in ems, or null for a painted space). Returns `[{ text, gap }]`, `gap`
 * being the gap after that piece, or null when the line has no such gaps or
 * does not line up with them.
 */
function gapPieces(line, spaceGaps) {
  if (!Array.isArray(spaceGaps) || !spaceGaps.some(Number.isFinite)) return null;
  // Only words parted by single spaces line up with the gaps one to one.
  if (!/^\S+(?: \S+)*$/u.test(line)) return null;
  const parts = line.split(/( )/u);
  if ((parts.length - 1) / 2 !== spaceGaps.length) return null;
  const pieces = [{ text: parts[0], gap: null }];
  for (let index = 1; index < parts.length; index += 2) {
    const gap = spaceGaps[(index - 1) / 2];
    if (Number.isFinite(gap)) {
      pieces.at(-1).gap = gap;
      pieces.push({ text: parts[index + 1], gap: null });
    } else {
      pieces.at(-1).text += parts[index] + parts[index + 1];
    }
  }
  return pieces;
}

/**
 * Letter spacing in points per character at `fontSize`, for a letter spacing
 * recorded as a fraction of the font size. Detection records it per object
 * and per line of a paragraph; it only means something together with the
 * object's `textScaleX`.
 */
function characterSpacingOf(letterSpacing, fontSize) {
  const value = Number(letterSpacing);
  if (!Number.isFinite(value)) return 0;
  return clamp(value, MINIMUM_LETTER_SPACING, MAXIMUM_LETTER_SPACING) * fontSize;
}

/**
 * Fit a line of natural width `naturalWidth` (points, with any letter
 * spacing already in it) to `wantedWidth`.
 * A line that has to grow does so between its words first, like the
 * justified line it most likely was; stretching the letters instead would
 * visibly fatten them. Only a line without spaces, a line that has to
 * shrink, or what the word gaps cannot take is scaled.
 */
function fitLine(line, naturalWidth, wantedWidth, fontSize) {
  const gaps = line.split(" ").length - 1;
  let wordSpacing = 0;
  if (wantedWidth > naturalWidth && gaps > 0) {
    wordSpacing = Math.min((wantedWidth - naturalWidth) / gaps, MAXIMUM_EXTRA_WORD_GAP * fontSize);
  }
  const spacedWidth = naturalWidth + wordSpacing * gaps;
  return { wordSpacing, scaleX: clamp(wantedWidth / spacedWidth, MINIMUM_LINE_SCALE, MAXIMUM_LINE_SCALE), gaps };
}

async function drawPdfTextObject(pdfPage, object, scale, resolveFont, PDFLib, measureEditorText) {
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
  // Matched text breaks where the editor breaks it; a plain box is wrapped in the font it is exported in.
  const followsEditor = matched && Boolean(measureEditorText);
  let lines = text.split("\n");
  if (wraps && followsEditor) {
    lines = layoutWrappedText(object, text, Math.max(1, object.w / scaleX), (value) => measureEditorText(object, value));
  } else if (wraps) {
    lines = layoutWrappedText(
      object,
      text,
      Math.max(1, object.w * scale - padding * 2) / scaleX,
      (value) => font.widthOfTextAtSize(value, fontSize),
    );
  }
  const targets = matched ? lineTargets(object, lines, { multiline, scaleX, measureEditorText }) : [];
  const characterSpacing = matched ? characterSpacingOf(object.letterSpacing, fontSize) : 0;

  const textOptions = {
    size: fontSize,
    font,
    color: pdfRgb(PDFLib, object.color),
    opacity: matched ? clamp(Number(object.textOpacity) || 1, 0.1, 1) : 1,
    // Text that was invisible in the source (an OCR layer) stays that way until it is edited.
    invisible: Boolean(object.invisible) && !object.modified,
  };
  const firstBaseline = pageHeight - (object.y + metrics.baselineOffset) * scale;
  const availableWidth = Math.max(1, object.w * scale - padding * 2);

  // Nothing is clipped: text overflowing its box is better than text silently
  // cut off. Lines that cannot be wrapped are condensed to fit instead.
  for (const [index, line] of lines.entries()) {
    if (!line) continue;
    const fontWidth = font.widthOfTextAtSize(line, fontSize);
    const target = targets[index];
    // Letter spacing is only applied where the line is fitted to a width:
    // `textScaleX` alone already has the spacing in it, as wider letters.
    let lineSpacing = target
      ? (target.letterSpacing !== undefined ? characterSpacingOf(target.letterSpacing, fontSize) : characterSpacing)
      : 0;
    // The spacing after the last letter is not part of a line's width.
    const spreadWidth = lineSpacing ? font.widthOfTextAtSize(line, fontSize, lineSpacing) - lineSpacing : fontWidth;
    // Spacing so tight that nothing of the line would be left is not applied.
    if (spreadWidth <= 0) lineSpacing = 0;
    // Gaps the source left between words without painting a space are
    // repeated exactly rather than evened out with the other word gaps:
    // letters painted in another font, say, fill them.
    const pieces = target ? gapPieces(line, target.spaceGaps) : null;
    const advanceOf = (text) => font.widthOfTextAtSize(text, fontSize, lineSpacing);
    const gapAfter = (piece) => piece.gap * fontSize - lineSpacing;
    const naturalWidth = pieces
      ? pieces.reduce((sum, piece) => sum + advanceOf(piece.text) + (piece.gap === null ? 0 : gapAfter(piece)), 0) - lineSpacing
      : (lineSpacing ? spreadWidth : fontWidth);
    let lineScaleX = scaleX;
    let wordSpacing = 0;
    let measured = naturalWidth * scaleX;
    if (target && naturalWidth > 0) {
      const spacedText = pieces ? pieces.map((piece) => piece.text).join("") : line;
      const fit = fitLine(spacedText, naturalWidth, target.width * scale, fontSize);
      lineScaleX = fit.scaleX;
      wordSpacing = fit.wordSpacing;
      measured = (naturalWidth + wordSpacing * fit.gaps) * lineScaleX;
    }
    const spacing = { wordSpacing, characterSpacing: lineSpacing };
    /** Draw the line under `matrix`, with the gaps of its own where it has them. */
    const drawLine = (options) => {
      drawTextLine(pdfPage, PDFLib, line, pieces ? { ...options, spaceGaps: target.spaceGaps } : options);
    };
    if (!wraps && measured > availableWidth * LINE_FIT_TOLERANCE) {
      const condensing = Math.max(MINIMUM_LINE_CONDENSING, availableWidth / measured);
      lineScaleX *= condensing;
      measured *= condensing;
    }

    if (rotated) {
      // Editor angles are clockwise with y pointing down; PDF angles are counter-clockwise with y up.
      const angle = -rotation * Math.PI / 180;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      drawLine({
        ...textOptions,
        ...spacing,
        matrix: [cos * lineScaleX, sin * lineScaleX, -sin, cos, object.x * scale, firstBaseline],
        y: -index * lineHeight,
      });
      continue;
    }

    let x = object.x * scale + padding;
    let y = firstBaseline - index * lineHeight;
    if (target?.x !== undefined) {
      // A line of an untouched paragraph goes exactly where the source has it.
      x = target.x * scale;
      y = pageHeight - target.baseline * scale;
    } else if (object.align === "center") {
      x = object.x * scale + (object.w * scale - measured) / 2;
    } else if (object.align === "right") {
      x = (object.x + object.w) * scale - measured - padding;
    }
    drawLine({ ...textOptions, ...spacing, matrix: [lineScaleX, 0, 0, 1, x, 0], y });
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
      const cellLines = wrapTextLines(
        text,
        Math.max(1, columnWidth - 8 * scale),
        (value) => font.widthOfTextAtSize(value, fontSize),
      );
      const firstLineY = y + height - (rowIndex + 1) * rowHeight + (rowHeight - fontSize) / 2 + fontSize * 0.15;
      cellLines.forEach((cellLine, lineIndex) => {
        font.drawText(pdfPage, cellLine, {
          x: x + columnIndex * columnWidth + 4 * scale,
          y: firstLineY - lineIndex * fontSize * TABLE_LINE_HEIGHT,
          size: fontSize,
          color: PDFLib.rgb(0.08, 0.1, 0.15),
        });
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
async function drawNativeEditorObjects({
  pdfPage, pageObjects, objects, scale, resolveFont, embedImage, PDFLib, measureEditorText,
}) {
  for (const object of pageObjects) {
    if (object.deleted || object.type === "rowCollapse") continue;
    if (isTextObject(object)) {
      if (!String(object.text ?? "").trim() || isCoveredByLaterOpaqueObject(objects, object)) continue;
      await drawPdfTextObject(pdfPage, object, scale, resolveFont, PDFLib, measureEditorText);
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
  // Text of form fields and annotations is not detected as text objects, so
  // nothing would redraw it: it stays in the picture.
  const keptText = new Set();
  let annotationDepth = 0;
  operatorList.fnArray.forEach((operation, index) => {
    if (operation === OPS.beginAnnotation) annotationDepth += 1;
    else if (operation === OPS.endAnnotation) annotationDepth = Math.max(0, annotationDepth - 1);
    else if (annotationDepth > 0) keptText.add(index);
  });
  const canvas = createCanvas();
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const context = canvas.getContext("2d");
  await sourcePage.render({
    canvasContext: context,
    viewport,
    operationsFilter: (index) => keptText.has(index) || !textOperations.has(operatorList.fnArray[index]),
  }).promise;
  return { canvas, context };
}

/**
 * What is needed to keep using the source's fonts: its font dictionaries and
 * embedded font files, the character codes each font painted, and a copier
 * that carries a dictionary over into the output.
 */
async function loadSourceFonts(sourceBytes, pdfDocumentProxy, output, pdfjsLib, PDFLib) {
  try {
    const source = await PDFLib.PDFDocument.load(sourceBytes, { updateMetadata: false });
    return {
      sourceFonts: readSourceFonts(source, PDFLib),
      sourceGlyphs: await collectSourceGlyphs(pdfDocumentProxy, pdfjsLib),
      copier: PDFLib.PDFObjectCopier.for(source.context, output.context),
    };
  } catch (error) {
    // PDF.js opens files PDF-lib rejects; export still works, just without the original fonts.
    console.warn("Source fonts cannot be reused for export", error);
    return { sourceFonts: { dictionaries: new Map(), programs: new Map() }, sourceGlyphs: new Map(), copier: null };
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
 * Text keeps the source PDF's fonts wherever they have the glyphs. For the
 * rest, `loadLocalFont({ name, bold, italic })` may supply the installed font
 * of that name and `loadFallbackFont({ family, bold, italic })` a Unicode
 * font of the given kind ("sans" or "serif"); both resolve to font file bytes
 * or null. `measureEditorText(object, line)` gives the unscaled width, in
 * editor pixels, of a line of text in the font the editor shows the object
 * in; with it, edited text comes out exactly as wide as it was shown.
 * `onWarning` is called with
 * `{ type: "substituted-fonts", substitutions: [{ from, to }] }` when text had
 * to leave its font and `{ type: "unsupported-characters", characters }` when
 * characters had to be replaced.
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
  loadLocalFont = null,
  loadFallbackFont = null,
  measureEditorText = null,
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
    PDFLib,
    fontkit,
    ...await loadSourceFonts(sourceBytes, pdfDocumentProxy, output, pdfjsLib, PDFLib),
    loadLocalFont,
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
      measureEditorText,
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
