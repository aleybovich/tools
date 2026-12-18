/**
 * Paperwork PDF Core
 *
 * Framework-free helpers for grouping positioned PDF text into paragraphs and
 * exporting a sanitized PDF whose visible text remains genuine PDF text.
 *
 * Runtime dependencies are injected so this module can be hosted from any
 * static server with PDF.js, PDF-lib, and @pdf-lib/fontkit.
 */

const DEFAULT_PARAGRAPH_OPTIONS = Object.freeze({
  baselineTolerance: 0.3,
  maximumLineGap: 1.85,
  leftEdgeTolerance: 0.45,
  minimumProseCharacters: 18,
});

const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value));

function baselineOf(object) {
  return (Number(object.sourceY) || Number(object.y) || 0)
    + (Number(object.baselineOffset) || (Number(object.fontSize) || 12) * 0.9);
}

function sourceBounds(object) {
  return {
    x: Number.isFinite(object.sourceX) ? object.sourceX : object.x,
    y: Number.isFinite(object.sourceY) ? object.sourceY : object.y,
    w: Number.isFinite(object.sourceW) ? object.sourceW : object.w,
    h: Number.isFinite(object.sourceH) ? object.sourceH : object.h,
  };
}

function normalizedColor(color) {
  return String(color || "").replace(/^#/, "").toLowerCase();
}

function normalizedFontName(object) {
  return String(object.fontRawName || object.fontFamily || "")
    .replace(/^[A-Z]{6}\+/, "")
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase();
}

function typographyMatches(first, second) {
  const maximumSize = Math.max(Number(first.fontSize) || 12, Number(second.fontSize) || 12);
  return Math.abs((Number(first.fontSize) || 12) - (Number(second.fontSize) || 12)) <= maximumSize * 0.08
    && normalizedFontName(first) === normalizedFontName(second)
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

  return {
    ...first,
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
    })),
  };
}

export function isMultilineTextObject(object) {
  return Boolean(
    object?.multiline
    || object?.paragraphLines?.length > 1
    || /[\r\n]/.test(String(object?.text || "")),
  );
}

/**
 * Wrap text with an injected width-measurement function. Explicit newlines are
 * preserved, and an overlong word is split only when it cannot fit by itself.
 */
export function wrapTextLines(text, maximumWidth, measureText) {
  const lines = [];
  const splitLongWord = (word) => {
    const parts = [];
    let part = "";
    for (const character of word) {
      const next = `${part}${character}`;
      if (part && measureText(next) > maximumWidth) {
        parts.push(part);
        part = character;
      } else {
        part = next;
      }
    }
    if (part || !parts.length) parts.push(part);
    return parts;
  };

  for (const paragraph of String(text).replace(/\r\n?/g, "\n").split("\n")) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push("");
      continue;
    }
    let line = "";
    for (const word of words) {
      const pieces = measureText(word) > maximumWidth ? splitLongWord(word) : [word];
      for (const piece of pieces) {
        const next = line ? `${line} ${piece}` : piece;
        if (line && measureText(next) > maximumWidth) {
          lines.push(line);
          line = piece;
        } else {
          line = next;
        }
      }
    }
    lines.push(line);
  }
  return lines;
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

export function rectangleOverlap(first, second, padding = 0) {
  const left = Math.max(first.x, second.x - padding);
  const top = Math.max(first.y, second.y - padding);
  const right = Math.min(first.x + first.w, second.x + second.w + padding);
  const bottom = Math.min(first.y + first.h, second.y + second.h + padding);
  return Math.max(0, right - left) * Math.max(0, bottom - top);
}

export function isCoveredByLaterOpaqueObject(objects, object) {
  const objectIndex = objects.indexOf(object);
  return objects.some((candidate, candidateIndex) => (
    candidateIndex > objectIndex
    && !candidate.deleted
    && candidate.page === object.page
    && (
      ["whiteout", "image", "table"].includes(candidate.type)
      || (["pdfImage", "pdfGraphic"].includes(candidate.type) && candidate.modified)
    )
    && rectangleOverlap(object, candidate) > object.w * object.h * 0.05
  ));
}

export function collectVisibleTextObjects(objects) {
  return objects.filter((object) => (
    !object.deleted
    && (object.type === "text" || object.type === "pdfText")
    && typeof object.text === "string"
    && object.text.trim()
    && !isCoveredByLaterOpaqueObject(objects, object)
  ));
}

function dataBytes(source) {
  return Uint8Array.from(atob(source.split(",")[1]), (character) => character.charCodeAt(0));
}

function cleanPdfFontName(rawName) {
  return String(rawName || "").replace(/^[A-Z]{6}\+/, "");
}

function normalizedFontKey(name) {
  return cleanPdfFontName(name).replace(/[^a-z0-9]/gi, "").toLowerCase();
}

function embeddedFontPrograms(sourcePdf, PDFLib) {
  const programs = new Map();
  const { PDFName, PDFDict, PDFArray, PDFRawStream } = PDFLib;
  const fontName = PDFName.of("Font");
  const baseFontName = PDFName.of("BaseFont");
  const descendantsName = PDFName.of("DescendantFonts");
  const descriptorName = PDFName.of("FontDescriptor");

  for (const page of sourcePdf.getPages()) {
    let fonts;
    try {
      fonts = page.node.Resources()?.lookupMaybe(fontName, PDFDict);
    } catch {
      fonts = null;
    }
    if (!fonts) continue;
    for (const [, reference] of fonts.entries()) {
      try {
        const font = sourcePdf.context.lookup(reference, PDFDict);
        const baseName = String(font.get(baseFontName) || "").replace(/^\//, "");
        const descendants = font.lookupMaybe(descendantsName, PDFArray);
        const descriptorOwner = descendants ? descendants.lookup(0, PDFDict) : font;
        const descriptor = descriptorOwner.lookupMaybe(descriptorName, PDFDict);
        if (!descriptor) continue;
        let stream = null;
        for (const key of ["FontFile2", "FontFile3", "FontFile"]) {
          stream = descriptor.lookupMaybe(PDFName.of(key), PDFRawStream);
          if (stream) break;
        }
        if (!stream) continue;
        programs.set(
          normalizedFontKey(baseName),
          new Uint8Array(PDFLib.decodePDFRawStream(stream).decode()),
        );
      } catch (error) {
        console.warn("Could not reuse an embedded PDF font", error);
      }
    }
  }
  return programs;
}

function createExportFontResolver(output, programs, PDFLib) {
  const cache = new Map();
  const programEntries = [...programs.entries()];
  const standardName = (object) => {
    const bold = Number(object.fontWeight) >= 600;
    const italic = object.fontStyle === "italic" || object.fontStyle === "oblique";
    if (bold && italic) return PDFLib.StandardFonts.HelveticaBoldOblique;
    if (bold) return PDFLib.StandardFonts.HelveticaBold;
    if (italic) return PDFLib.StandardFonts.HelveticaOblique;
    return PDFLib.StandardFonts.Helvetica;
  };
  const fallback = async (object, text) => {
    const name = standardName(object);
    if (!cache.has(name)) cache.set(name, await output.embedFont(name));
    const font = cache.get(name);
    font.encodeText(text);
    return font;
  };

  return async (object, text) => {
    const requested = normalizedFontKey(object.fontRawName || object.fontFamily || "");
    const match = programEntries.find(([key]) => (
      key === requested || (requested.length >= 5 && (key.includes(requested) || requested.includes(key)))
    ));
    if (!match) return fallback(object, text);
    const cacheKey = `embedded:${match[0]}`;
    try {
      if (!cache.has(cacheKey)) cache.set(cacheKey, await output.embedFont(match[1], { subset: false }));
      const font = cache.get(cacheKey);
      font.encodeText(text);
      return font;
    } catch (error) {
      console.warn(`Embedded font ${object.fontRawName || ""} cannot encode this replacement`, error);
      return fallback(object, text);
    }
  };
}

function pdfRgb(PDFLib, hex) {
  const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || "");
  const channels = match ? match.slice(1).map((value) => Number.parseInt(value, 16) / 255) : [0.19, 0.23, 0.25];
  return PDFLib.rgb(...channels);
}

async function drawPdfTextObject(pdfPage, object, scale, resolveFont, PDFLib) {
  if (Math.abs(Number(object.textRotation) || 0) > 0.5) {
    throw new Error("Editable export does not support rotated text yet");
  }
  const usesMatchedStyle = object.type === "pdfText" || object.matchedTextStyle;
  const fontSize = object.fontSize * scale;
  const scaleX = usesMatchedStyle && Number.isFinite(object.textScaleX) ? object.textScaleX : 1;
  let font = await resolveFont(object, object.text);
  const padding = usesMatchedStyle ? 0 : 4 * scale;
  const availableWidth = Math.max(1, object.w * scale - padding * 2);
  const multiline = isMultilineTextObject(object);
  const lines = usesMatchedStyle && !multiline
    ? String(object.text).split("\n")
    : wrapTextLines(
      object.text,
      availableWidth / scaleX,
      (value) => font.widthOfTextAtSize(value, fontSize),
    );
  const lineHeight = (Number(object.lineHeight) || object.fontSize * 1.2) * scale;
  const baselineOffset = (object.baselineOffset || object.fontSize * 0.9) * scale;
  const linesInsideBox = Math.max(1, Math.floor(
    Math.max(0, object.h * scale - baselineOffset) / Math.max(lineHeight, 1),
  ) + 1);
  const maximumLines = usesMatchedStyle && !multiline ? lines.length : linesInsideBox;
  const pageHeight = pdfPage.getHeight();
  const clipPadding = object.type === "pdfText" ? 4 * scale : 0;
  const clipX = object.x * scale - clipPadding;
  const clipY = pageHeight - (object.y + object.h) * scale - clipPadding;
  const clipWidth = object.w * scale + clipPadding * 2;
  const clipHeight = object.h * scale + clipPadding * 2;
  const firstBaseline = usesMatchedStyle
    ? pageHeight - (object.y + (object.baselineOffset || object.fontSize * 0.9)) * scale
    : pageHeight - (object.y + 2) * scale - fontSize * 0.85;

  for (let index = 0; index < Math.min(lines.length, maximumLines); index += 1) {
    const line = lines[index];
    if (!line) continue;
    try {
      font.encodeText(line);
    } catch {
      font = await resolveFont({ ...object, fontRawName: "Helvetica", fontFamily: "Helvetica" }, line);
    }
    const measured = font.widthOfTextAtSize(line, fontSize) * scaleX;
    let x = object.x * scale + padding;
    if (object.align === "center") x = object.x * scale + (object.w * scale - measured) / 2;
    if (object.align === "right") x = (object.x + object.w) * scale - measured - padding;
    pdfPage.pushOperators(
      PDFLib.pushGraphicsState(),
      PDFLib.rectangle(clipX, clipY, clipWidth, clipHeight),
      PDFLib.clip(),
      PDFLib.endPath(),
      PDFLib.concatTransformationMatrix(scaleX, 0, 0, 1, x, 0),
    );
    pdfPage.drawText(line, {
      x: 0,
      y: firstBaseline - index * lineHeight,
      size: fontSize,
      font,
      color: pdfRgb(PDFLib, object.color),
      opacity: usesMatchedStyle ? clamp(Number(object.textOpacity) || 1, 0.1, 1) : 1,
    });
    pdfPage.pushOperators(PDFLib.popGraphicsState());
  }
}

async function embedEditorImage(output, source) {
  const bytes = dataBytes(source);
  return /^data:image\/(jpe?g)/i.test(source) ? output.embedJpg(bytes) : output.embedPng(bytes);
}

async function drawPdfImageObject(output, pdfPage, object, scale) {
  const image = await embedEditorImage(output, object.src);
  let x = object.x * scale;
  let y = pdfPage.getHeight() - (object.y + object.h) * scale;
  let width = object.w * scale;
  let height = object.h * scale;
  if (object.type === "image") {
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

async function drawPdfTableObject(output, pdfPage, object, scale, fontCache, PDFLib) {
  if (!object.cells?.length || !object.cells[0]?.length) return;
  if (!fontCache.regular) fontCache.regular = await output.embedFont(PDFLib.StandardFonts.Helvetica);
  if (!fontCache.bold) fontCache.bold = await output.embedFont(PDFLib.StandardFonts.HelveticaBold);
  const rows = object.cells.length;
  const columns = object.cells[0].length;
  const x = object.x * scale;
  const y = pdfPage.getHeight() - (object.y + object.h) * scale;
  const width = object.w * scale;
  const height = object.h * scale;
  const rowHeight = height / rows;
  const columnWidth = width / columns;
  const lineColor = PDFLib.rgb(0.19, 0.22, 0.29);
  pdfPage.drawRectangle({ x, y, width, height, color: PDFLib.rgb(1, 1, 1) });
  for (let row = 0; row <= rows; row += 1) {
    pdfPage.drawLine({
      start: { x, y: y + row * rowHeight },
      end: { x: x + width, y: y + row * rowHeight },
      thickness: 0.7 * scale,
      color: lineColor,
    });
  }
  for (let column = 0; column <= columns; column += 1) {
    pdfPage.drawLine({
      start: { x: x + column * columnWidth, y },
      end: { x: x + column * columnWidth, y: y + height },
      thickness: 0.7 * scale,
      color: lineColor,
    });
  }
  object.cells.forEach((row, rowIndex) => row.forEach((cell, columnIndex) => {
    const font = rowIndex === 0 ? fontCache.bold : fontCache.regular;
    const fontSize = Math.min(10 * scale, rowHeight * 0.42);
    pdfPage.drawText(String(cell || ""), {
      x: x + columnIndex * columnWidth + 4 * scale,
      y: y + height - (rowIndex + 1) * rowHeight + (rowHeight - fontSize) / 2 + fontSize * 0.15,
      size: fontSize,
      font,
      color: PDFLib.rgb(0.08, 0.1, 0.15),
      maxWidth: Math.max(1, columnWidth - 8 * scale),
    });
  }));
}

function coverImportedSource(context, object, scale) {
  const horizontalPadding = (object.type === "pdfText" ? 3 : 2) * scale;
  const verticalPadding = 2 * scale;
  context.fillStyle = "#ffffff";
  context.fillRect(
    object.sourceX * scale - horizontalPadding,
    object.sourceY * scale - verticalPadding,
    object.sourceW * scale + horizontalPadding * 2,
    object.sourceH * scale + verticalPadding * 2,
  );
}

function applyRowCollapse(context, collapse, scale, createCanvas) {
  const sourceX = Math.max(0, Math.round(collapse.x * scale));
  const sourceY = Math.max(0, Math.round(collapse.cutBottom * scale));
  const destinationY = Math.max(0, Math.round(collapse.cutTop * scale));
  const width = Math.min(context.canvas.width - sourceX, Math.round(collapse.w * scale));
  const sourceHeight = Math.min(context.canvas.height - sourceY, Math.round((collapse.tableBottom - collapse.cutBottom) * scale));
  const clearHeight = Math.min(context.canvas.height - destinationY, Math.round((collapse.tableBottom - collapse.cutTop) * scale));
  if (width <= 0 || sourceHeight <= 0 || clearHeight <= 0) return;
  const buffer = createCanvas();
  buffer.width = width;
  buffer.height = sourceHeight;
  buffer.getContext("2d").drawImage(context.canvas, sourceX, sourceY, width, sourceHeight, 0, 0, width, sourceHeight);
  context.fillStyle = "#ffffff";
  context.fillRect(sourceX, destinationY, width, clearHeight);
  context.drawImage(buffer, 0, 0, width, sourceHeight, sourceX, destinationY, width, sourceHeight);
}

function prepareSanitizedBackground(context, pageIndex, scale, objects, createCanvas) {
  const pageObjects = objects.filter((object) => object.page === pageIndex);
  pageObjects.filter((object) => object.type === "rowCollapse")
    .forEach((collapse) => applyRowCollapse(context, collapse, scale, createCanvas));
  for (const object of pageObjects) {
    if (!["pdfImage", "pdfGraphic"].includes(object.type) || (!object.modified && !object.deleted)) continue;
    coverImportedSource(context, object, scale);
  }
}

async function drawNativeEditorObjects(output, pdfPage, pageIndex, scale, resolveFont, objects, PDFLib) {
  const tableFonts = {};
  for (const object of objects.filter((candidate) => candidate.page === pageIndex)) {
    if (object.deleted || object.type === "rowCollapse") continue;
    if (object.type === "text" || object.type === "pdfText") {
      if (!isCoveredByLaterOpaqueObject(objects, object)) {
        await drawPdfTextObject(pdfPage, object, scale, resolveFont, PDFLib);
      }
    } else if (object.type === "whiteout") {
      pdfPage.drawRectangle({
        x: object.x * scale,
        y: pdfPage.getHeight() - (object.y + object.h) * scale,
        width: object.w * scale,
        height: object.h * scale,
        color: pdfRgb(PDFLib, object.color || "#ffffff"),
      });
    } else if (object.type === "image" || (["pdfImage", "pdfGraphic"].includes(object.type) && object.modified)) {
      await drawPdfImageObject(output, pdfPage, object, scale);
    } else if (object.type === "table") {
      await drawPdfTableObject(output, pdfPage, object, scale, tableFonts, PDFLib);
    }
  }
}

/**
 * Build a new, non-incremental PDF.
 *
 * Original text-paint operators are omitted from the background. Final visible
 * text is then embedded as real PDF text, reusing source font programs when
 * possible. The function returns Uint8Array PDF bytes and performs no download.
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
  onProgress = null,
}) {
  if (!sourceBytes || !pdfDocumentProxy || !pages?.length) throw new Error("A loaded source PDF is required");
  if (!pdfjsLib?.OPS || !PDFLib?.PDFDocument || !fontkit) throw new Error("PDF.js, PDF-lib, and fontkit are required");

  const output = await PDFLib.PDFDocument.create();
  output.registerFontkit(fontkit);
  const sourceStructure = await PDFLib.PDFDocument.load(sourceBytes, { updateMetadata: false });
  const resolveFont = createExportFontResolver(output, embeddedFontPrograms(sourceStructure, PDFLib), PDFLib);
  output.setTitle(title);
  output.setProducer(producer);

  for (let pageIndex = 0; pageIndex < pdfDocumentProxy.numPages; pageIndex += 1) {
    onProgress?.({ pageIndex, pageCount: pdfDocumentProxy.numPages });
    const sourcePage = await pdfDocumentProxy.getPage(pageIndex + 1);
    const viewport = sourcePage.getViewport({ scale: 2 });
    const operatorList = await sourcePage.getOperatorList();
    const textOperations = new Set([
      pdfjsLib.OPS.showText,
      pdfjsLib.OPS.showSpacedText,
      pdfjsLib.OPS.nextLineShowText,
      pdfjsLib.OPS.nextLineSetSpacingShowText,
    ]);
    const canvas = createCanvas();
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext("2d");
    await sourcePage.render({
      canvasContext: context,
      viewport,
      operationsFilter: (index) => !textOperations.has(operatorList.fnArray[index]),
    }).promise;
    prepareSanitizedBackground(context, pageIndex, viewport.width / pages[pageIndex].width, objects, createCanvas);
    const background = await output.embedPng(dataBytes(canvas.toDataURL("image/png")));
    const page = output.addPage([pages[pageIndex].pdfWidth, pages[pageIndex].pdfHeight]);
    page.drawImage(background, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
    await drawNativeEditorObjects(
      output,
      page,
      pageIndex,
      page.getWidth() / pages[pageIndex].width,
      resolveFont,
      objects,
      PDFLib,
    );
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
