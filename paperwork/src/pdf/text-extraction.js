/** Text detection: positions, fonts, colours, and ink opacity of PDF text. */

import { clamp } from "../../lib/geometry.js";
import { groupTextObjectsIntoParagraphs } from "../../lib/paragraphs.js";
import { drawScaledText, sourceCanvasFont, sourceTextWidth } from "../canvas-text.js";
import { FALLBACK_TEXT_COLOR, NEW_TEXT_COLOR } from "../constants.js";
import { isRotatedText } from "../object-types.js";
import { colorDistance, operatorCmyk, operatorGray, operatorRgb, rgbHex } from "../utils/color.js";
import { uid } from "../utils/id.js";
import { getFontMetadata } from "./fonts.js";
import { pdfjsLib } from "./pdfjs.js";

/** PDF text rendering modes that paint nothing (3: invisible, 7: clip only). */
const INVISIBLE_RENDERING_MODES = new Set([3, 7]);

/** Letter spacing below this fraction of the font size is taken for none. */
const MINIMUM_LETTER_SPACING = 0.01;

/**
 * Text in the form in which text items and painted glyphs are compared.
 * PDF.js spells some glyphs out in its text items (a ligature as its
 * letters) and puts spaces where the PDF only moves to the next word; both
 * sides are therefore compared in compatibility form and without whitespace.
 * Accents are left out: a PDF may paint one as a glyph of its own, which
 * the text item joins with its letter. Decomposing (not composing) keeps
 * the form of a string equal to the forms of its glyphs put together.
 */
const matchingForm = (text) => String(text).normalize("NFKD").replace(/[\s\p{M}]+/gu, "");

/**
 * Replay a page's operator list and return every painted glyph with the fill
 * colour and visibility in effect when it was shown. Colour, rendering mode,
 * font size, and character spacing are part of the graphics state, so they
 * are saved and restored with it.
 *
 * Glyphs are listed by their text in matching form (see `matchingForm`),
 * one entry per UTF-16 unit; whitespace glyphs leave no entry. The first
 * entry of each glyph carries `glyphStart` and `gap`: the extra space
 * between the glyph and the letter before it, as a fraction of the font
 * size (the character spacing plus whatever the text operator moves between
 * the two). `gap` is null where that is not known or not letter spacing: at
 * the start of a run and next to a space. `spacesBefore` counts the
 * whitespace glyphs painted between the glyph and the one before it.
 */
function collectPaintedCharacters(operatorList) {
  const OPS = pdfjsLib.OPS;
  const pushOperations = new Set([OPS.save, OPS.paintFormXObjectBegin, OPS.beginGroup]);
  const popOperations = new Set([OPS.restore, OPS.paintFormXObjectEnd, OPS.endGroup]);
  const characters = [];
  const stack = [];
  let graphics = { fillColor: "#000000", invisible: false, fontSize: 0, characterSpacing: 0 };
  // Spaces can be painted by a text operator of their own, so this runs across operators.
  let spacesBefore = 0;

  for (let index = 0; index < operatorList.fnArray.length; index += 1) {
    const operation = operatorList.fnArray[index];
    const args = operatorList.argsArray[index];
    if (pushOperations.has(operation)) {
      stack.push({ ...graphics });
    } else if (popOperations.has(operation)) {
      graphics = stack.pop() ?? graphics;
    } else if (operation === OPS.setFillRGBColor) {
      graphics.fillColor = operatorRgb(args) || graphics.fillColor;
    } else if (operation === OPS.setFillGray) {
      graphics.fillColor = operatorGray(args) || graphics.fillColor;
    } else if (operation === OPS.setFillCMYKColor) {
      graphics.fillColor = operatorCmyk(args) || graphics.fillColor;
    } else if (operation === OPS.setTextRenderingMode) {
      graphics.invisible = INVISIBLE_RENDERING_MODES.has(args?.[0]);
    } else if (operation === OPS.setFont) {
      graphics.fontSize = Math.abs(Number(args?.[1])) || 0;
    } else if (operation === OPS.setCharSpacing) {
      graphics.characterSpacing = Number(args?.[0]) || 0;
    } else if (operation === OPS.showText) {
      const spacing = graphics.fontSize > 0 ? graphics.characterSpacing / graphics.fontSize : 0;
      let previousWasLetter = false;
      let moved = 0;
      for (const glyph of args?.[0] || []) {
        if (typeof glyph === "number") {
          // A number moves the following text back by that many thousandths of the font size.
          moved -= glyph / 1000;
          continue;
        }
        const unicode = glyph?.unicode || "";
        const isLetter = !glyph?.isSpace && Boolean(unicode.trim());
        const units = matchingForm(unicode).split("");
        if (!units.length && unicode.trim()) {
          // An accent painted on its own: part of the letter before it.
          moved = 0;
          continue;
        }
        const gap = previousWasLetter && isLetter ? spacing + moved : null;
        units.forEach((character, unit) => {
          characters.push({
            character,
            color: graphics.fillColor,
            invisible: graphics.invisible,
            ...(unit === 0 ? { glyphStart: true, gap, spacesBefore } : { gap: null }),
          });
        });
        if (units.length) spacesBefore = 0;
        else if (!isLetter && (glyph?.isSpace || unicode)) spacesBefore += 1;
        previousWasLetter = isLetter;
        moved = 0;
      }
    }
  }
  return characters;
}

/**
 * The letter spacing of a run of painted characters, as a fraction of the
 * font size, or 0. It takes most pairs of letters to agree: kerning moves a
 * few pairs, letter spacing moves nearly all of them by the same amount.
 */
function letterSpacingOf(painted) {
  const letters = painted.filter(({ glyphStart }) => glyphStart).length;
  const gaps = painted.map(({ gap }) => gap).filter(Number.isFinite).sort((first, second) => first - second);
  if (gaps.length < 3 || gaps.length < letters / 2) return 0;
  const median = gaps[Math.floor(gaps.length / 2)];
  return Math.abs(median) >= MINIMUM_LETTER_SPACING ? median : 0;
}

/**
 * Find how each text item was painted by matching the item strings against
 * the page's glyph stream. Returns one `{ color, invisible, letterSpacing }`
 * per item, or null where the item could not be located.
 *
 * Items come in the order their text is painted. An item that cannot be
 * found is assumed to take up about as many glyphs as it has characters, and
 * those are skipped: otherwise the next item could be found among them and
 * take on the colour, visibility, or spacing of different text.
 */
async function getTextPaintStyles(page, items) {
  const characters = collectPaintedCharacters(await page.getOperatorList());
  const stream = characters.map(({ character }) => character).join("");
  const styles = Array(items.length).fill(null);
  let cursor = 0;
  let skipped = 0;
  items.forEach((item, itemIndex) => {
    const text = matchingForm(item.str || "");
    if (!text) return;
    const start = stream.indexOf(text, cursor + skipped);
    if (start < 0) {
      skipped += text.length;
      return;
    }
    skipped = 0;
    const painted = characters.slice(start, start + text.length);
    // Where the gaps between letters are so wide that PDF.js put in a space
    // between most of them, those spaces already stand for the letter
    // spacing; it must not be applied on top of them. A space here and there
    // only stands for a gap between words the PDF did not paint as a space.
    const paintedSpaces = painted.slice(1).filter((character) => character.spacesBefore > 0).length;
    const textSpaces = (String(item.str).trim().match(/\s+/gu) || []).length;
    const letters = painted.filter(({ glyphStart }) => glyphStart).length;
    const spacingIsInText = textSpaces - paintedSpaces >= Math.max(2, letters / 2);
    const counts = new Map();
    for (const { color } of painted) counts.set(color, (counts.get(color) || 0) + 1);
    styles[itemIndex] = {
      color: [...counts.entries()].sort((first, second) => second[1] - first[1])[0]?.[0] || null,
      invisible: painted.every((character) => character.invisible),
      letterSpacing: spacingIsInText ? 0 : letterSpacingOf(painted),
    };
    cursor = start + text.length;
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
  context.font = sourceCanvasFont(object, object.fontSize);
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
    const naturalWidth = sourceTextWidth({ ...font, fontSize }, item.str);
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
    // Text painted invisibly (typically an OCR layer over a scan) stays invisible unless edited.
    if (paintStyles[itemIndex]?.invisible) object.invisible = true;
    // Letter spacing is kept for the export; the editor shows it as wider letters (`textScaleX`).
    if (paintStyles[itemIndex]?.letterSpacing) object.letterSpacing = paintStyles[itemIndex].letterSpacing;
    // The calibration compares upright boxes, so it cannot judge rotated text.
    const calibratable = !object.invisible && !isRotatedText(object);
    object.textOpacity = calibratable ? calibrateTextOpacity(canvas, object) : 1;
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
    // A paragraph's lines end at a shared margin by nature (most of all when justified); that is not a column of numbers.
    if (object.restoredFromEditMap || object.paragraphLines?.length > 1) continue;
    const rightEdge = object.sourceX + object.sourceW;
    const peers = textObjects.filter((candidate) => (
      Math.abs(candidate.sourceX + candidate.sourceW - rightEdge) <= 3.5
    ));
    if (peers.length < 3) continue;
    const leftEdges = peers.map((candidate) => candidate.sourceX);
    if (Math.max(...leftEdges) - Math.min(...leftEdges) >= 4) object.align = "right";
  }
}
