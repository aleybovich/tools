/**
 * Build a sanitized PDF: every page becomes a text-free raster background with
 * the final visible text, images, covers, and tables drawn on top as native
 * PDF objects.
 */

import { clamp, rectangleOverlap } from "./geometry.js";
import { normalizedFontKey } from "./fonts.js";
import { applyRowCollapse } from "./row-collapse.js";
import { isMultilineTextObject, wrapTextLines } from "./text-layout.js";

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
