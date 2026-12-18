/** Font naming and metadata for text detected in the source PDF. */

import { cleanPdfFontName } from "../../lib/fonts.js";

export function readableFontName(rawName) {
  return cleanPdfFontName(rawName)
    .replace(/MT$/i, "")
    .replace(/[-_]+/g, " ")
    .replace(/\bRoman\b/i, "")
    .replace(/\s+/g, " ")
    .trim() || "PDF font";
}

export function fallbackFontFamily(rawName, styleFamily) {
  const name = cleanPdfFontName(rawName);
  if (/arial/i.test(name)) return "Arial";
  if (/verdana/i.test(name)) return "Verdana";
  if (/helvetica/i.test(name)) return "Helvetica";
  if (/times/i.test(name)) return "Times New Roman";
  return styleFamily && styleFamily !== "sans-serif" ? styleFamily : "Arial";
}

/**
 * Describe the font of a PDF.js text item, and remember the CSS family
 * PDF.js registered for it in `fontFaces` so later edits can reuse it.
 */
export function getFontMetadata(page, item, style, fontFaces) {
  let fontObject = null;
  try {
    fontObject = page.commonObjs.get(item.fontName);
  } catch {
    fontObject = null;
  }
  const rawName = fontObject?.name || item.fontName || style?.fontFamily || "Arial";
  const cssFamily = fontObject?.loadedName || item.fontName || null;
  const weight = /bold|black|heavy|demi|semi/i.test(rawName) ? 700 : 400;
  const fontStyle = /italic|oblique/i.test(rawName) ? "italic" : "normal";
  if (cssFamily) fontFaces[rawName] = cssFamily;
  return {
    fontRawName: rawName,
    fontDisplayName: readableFontName(rawName),
    fontFamily: fallbackFontFamily(rawName, style?.fontFamily),
    fontCssFamily: cssFamily,
    fontWeight: weight,
    fontStyle,
    usesEmbeddedFont: Boolean(fontObject?.loadedName),
  };
}
