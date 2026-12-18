/** Text detection: positions, fonts, colours, and ink opacity of PDF text. */

import { clamp } from "../../lib/geometry.js";
import { groupTextObjectsIntoParagraphs } from "../../lib/paragraphs.js";
import { canvasFont, drawScaledText, measurePdfText } from "../canvas-text.js";
import { FALLBACK_TEXT_COLOR, NEW_TEXT_COLOR } from "../constants.js";
import { colorDistance, operatorCmyk, operatorGray, operatorRgb, rgbHex } from "../utils/color.js";
import { uid } from "../utils/id.js";
import { getFontMetadata } from "./fonts.js";
import { pdfjsLib } from "./pdfjs.js";

/**
 * Find the fill colour each text item was painted with by replaying the
 * page's operator list and matching its glyph stream against the item
 * strings. Returns one `{ color }` (or null when unmatched) per item.
 */
async function getTextPaintStyles(page, items) {
  const operatorList = await page.getOperatorList();
  const operations = pdfjsLib.OPS;
  const characters = [];
  let fillColor = "#000000";

  for (let index = 0; index < operatorList.fnArray.length; index += 1) {
    const operation = operatorList.fnArray[index];
    const args = operatorList.argsArray[index];
    if (operation === operations.setFillRGBColor) fillColor = operatorRgb(args) || fillColor;
    if (operation === operations.setFillGray) fillColor = operatorGray(args) || fillColor;
    if (operation === operations.setFillCMYKColor) fillColor = operatorCmyk(args) || fillColor;
    if (operation !== operations.showText) continue;
    const text = (args?.[0] || []).map((glyph) => (
      typeof glyph === "number" ? "" : glyph?.unicode || ""
    )).join("");
    for (let characterIndex = 0; characterIndex < text.length; characterIndex += 1) {
      characters.push({ character: text[characterIndex], color: fillColor });
    }
  }

  const stream = characters.map(({ character }) => character).join("");
  const styles = Array(items.length).fill(null);
  let cursor = 0;
  items.forEach((item, itemIndex) => {
    if (!item.str?.trim()) return;
    const start = stream.indexOf(item.str, cursor);
    if (start < 0) return;
    const counts = new Map();
    characters.slice(start, start + item.str.length).forEach(({ color }) => {
      counts.set(color, (counts.get(color) || 0) + 1);
    });
    styles[itemIndex] = {
      color: [...counts.entries()].sort((first, second) => second[1] - first[1])[0]?.[0] || null,
    };
    cursor = start + item.str.length;
  });
  return styles;
}

/**
 * Estimate a text colour from rendered pixels: take the most common edge
 * colour as background and average the pixels furthest from it.
 */
function sampleTextColor(canvas, x, y, width, height, fallback = NEW_TEXT_COLOR) {
  const scaleX = canvas.width / Number.parseFloat(canvas.style.width || canvas.width);
  const scaleY = canvas.height / Number.parseFloat(canvas.style.height || canvas.height);
  const left = clamp(Math.floor(x * scaleX), 0, canvas.width - 1);
  const top = clamp(Math.floor(y * scaleY), 0, canvas.height - 1);
  const sampleWidth = clamp(Math.ceil(width * scaleX), 1, canvas.width - left);
  const sampleHeight = clamp(Math.ceil(height * scaleY), 1, canvas.height - top);
  const pixels = canvas.getContext("2d").getImageData(left, top, sampleWidth, sampleHeight).data;
  const edgeHistogram = new Map();
  const colors = [];

  for (let row = 0; row < sampleHeight; row += 1) {
    for (let column = 0; column < sampleWidth; column += 1) {
      const index = (row * sampleWidth + column) * 4;
      if (pixels[index + 3] < 160) continue;
      const color = [pixels[index], pixels[index + 1], pixels[index + 2]];
      colors.push(color);
      if (row === 0 || column === 0 || row === sampleHeight - 1 || column === sampleWidth - 1) {
        const key = color.map((value) => Math.round(value / 8) * 8).join(",");
        edgeHistogram.set(key, (edgeHistogram.get(key) || 0) + 1);
      }
    }
  }
  if (!colors.length) return fallback;
  const backgroundKey = [...edgeHistogram.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "255,255,255";
  const background = backgroundKey.split(",").map(Number);
  const candidates = colors
    .map((color) => ({ color, distance: colorDistance(color, background) }))
    .filter((sample) => sample.distance > 24);
  if (!candidates.length) return fallback;
  const maximum = Math.max(...candidates.map((sample) => sample.distance));
  const core = candidates.filter((sample) => sample.distance >= maximum * 0.96);
  const average = [0, 1, 2].map((channel) => core.reduce((sum, sample) => sum + sample.color[channel], 0) / core.length);
  return rgbHex(...average);
}

function imageInkStrength(data) {
  let strength = 0;
  for (let index = 0; index < data.length; index += 4) {
    if (data[index + 3] < 160) continue;
    const luminance = data[index] * 0.2126 + data[index + 1] * 0.7152 + data[index + 2] * 0.0722;
    const darkness = 255 - luminance;
    if (darkness > 2) strength += darkness;
  }
  return strength;
}

function regionInkStrength(canvas, x, y, width, height) {
  const left = clamp(Math.floor(x), 0, canvas.width - 1);
  const top = clamp(Math.floor(y), 0, canvas.height - 1);
  const sampleWidth = clamp(Math.ceil(width), 1, canvas.width - left);
  const sampleHeight = clamp(Math.ceil(height), 1, canvas.height - top);
  const data = canvas.getContext("2d").getImageData(left, top, sampleWidth, sampleHeight).data;
  return imageInkStrength(data);
}

/**
 * Compare the ink in the source rendering with our own canvas rendering of
 * the same text to estimate how opaque the original glyphs were painted.
 */
function calibrateTextOpacity(sourceCanvas, object) {
  const width = Math.max(1, Math.ceil(object.w));
  const height = Math.max(1, Math.ceil(object.h));
  const rendered = document.createElement("canvas");
  rendered.width = width;
  rendered.height = height;
  const context = rendered.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.fillStyle = object.color || FALLBACK_TEXT_COLOR;
  context.font = canvasFont(object, object.fontSize);
  context.textBaseline = "alphabetic";
  drawScaledText(context, object, object.text, 0, object.baselineOffset || object.fontSize * 0.9);

  const sourceInk = regionInkStrength(sourceCanvas, object.x, object.y, object.w, object.h);
  const renderedInk = imageInkStrength(context.getImageData(0, 0, width, height).data);
  if (sourceInk <= 0 || renderedInk <= 0) return 1;
  return clamp(sourceInk / renderedInk, 0.35, 1);
}

/**
 * Detect the page's text runs and return them as `pdfText` objects, with
 * adjacent prose lines merged into paragraphs. CSS families PDF.js registered
 * for embedded fonts are recorded in `fontFaces`.
 */
export async function extractPageText(page, viewport, pageIndex, canvas, fontFaces) {
  const content = await page.getTextContent();
  const paintStyles = await getTextPaintStyles(page, content.items);
  const extracted = [];
  for (let itemIndex = 0; itemIndex < content.items.length; itemIndex += 1) {
    const item = content.items[itemIndex];
    if (!item.str?.trim()) continue;
    const transform = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const fontSize = Math.max(6, Math.hypot(transform[2], transform[3]));
    const style = content.styles[item.fontName] || {};
    const ascent = Number.isFinite(style.ascent) ? style.ascent : 0.9;
    const descent = Number.isFinite(style.descent) ? Math.abs(style.descent) : 0.2;
    const x = transform[4];
    const y = transform[5] - fontSize * ascent;
    const width = Math.max(4, item.width * viewport.scale);
    const height = Math.max(fontSize * (ascent + descent), 8);
    const font = getFontMetadata(page, item, style, fontFaces);
    const color = paintStyles[itemIndex]?.color || sampleTextColor(canvas, x, y, width, height, FALLBACK_TEXT_COLOR);
    const naturalWidth = measurePdfText({ ...font, fontSize }, item.str);
    const textScaleX = naturalWidth > 0 ? clamp(width / naturalWidth, 0.5, 2) : 1;

    const object = {
      id: uid(),
      type: "pdfText",
      page: pageIndex,
      x,
      y,
      w: width,
      h: height,
      text: item.str,
      fontSize,
      color,
      ...font,
      baselineOffset: fontSize * ascent,
      fontAscent: ascent,
      fontDescent: descent,
      textScaleX,
      textRotation: Math.atan2(transform[1], transform[0]) * 180 / Math.PI,
      align: "left",
      modified: false,
      sourceX: x,
      sourceY: y,
      sourceW: width,
      sourceH: height,
    };
    object.textOpacity = calibrateTextOpacity(canvas, object);
    extracted.push(object);
  }
  return groupTextObjectsIntoParagraphs(extracted);
}

/**
 * Mark text as right-aligned when at least three runs on the page share its
 * right edge but start at different left edges (typical for number columns).
 */
export function inferTextAlignments(pageObjects) {
  const textObjects = pageObjects.filter((object) => object.type === "pdfText" && !object.deleted);

  for (const object of textObjects) {
    if (object.restoredFromEditMap) continue;
    const rightEdge = object.sourceX + object.sourceW;
    const peers = textObjects.filter((candidate) => (
      Math.abs(candidate.sourceX + candidate.sourceW - rightEdge) <= 3.5
    ));
    if (peers.length < 3) continue;
    const leftEdges = peers.map((candidate) => candidate.sourceX);
    if (Math.max(...leftEdges) - Math.min(...leftEdges) >= 4) object.align = "right";
  }
}
