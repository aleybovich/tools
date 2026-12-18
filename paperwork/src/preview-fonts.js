/**
 * Editor fonts for letters a PDF's own copy of a font does not contain.
 *
 * The export draws such letters with the installed font of the same name or,
 * failing that, with a bundled Noto face of the same weight and slant. The
 * editor registers one CSS font per document font that resolves the same
 * way, so such text looks, and measures, like the exported result instead of
 * like the browser's default font.
 *
 * This follows the common case, a PDF that embeds only the letters it used.
 * Where the export finds the letters elsewhere (a completely embedded font,
 * or a standard PDF font when no installed font matches), the preview can
 * differ from it in typeface.
 */

import { cleanPdfFontName, genericFontFamily, normalizedFontKey } from "../lib/fonts.js";

const FAMILY_PREFIX = "paperwork-substitute-";

/** Bundled Unicode fonts (Latin incl. Vietnamese, Cyrillic, Greek). */
const FALLBACK_FONT_FILES = { sans: "NotoSans", serif: "NotoSerif" };

/** Family name -> FontFace */
const registered = new Map();
let onLoaded = null;

export const isBoldText = (object) => Number(object.fontWeight) >= 600;
export const isItalicText = (object) => object.fontStyle === "italic" || object.fontStyle === "oblique";

/** URL of the bundled fallback font for a kind of text ("sans" or "serif") and style. */
export function fallbackFontUrl({ family, bold, italic }) {
  const style = `${bold ? "Bold" : ""}${italic ? "Italic" : ""}` || "Regular";
  const file = `${FALLBACK_FONT_FILES[family] ?? FALLBACK_FONT_FILES.sans}-${style}.ttf`;
  return new URL(`../vendor/fonts/${file}`, import.meta.url);
}

/**
 * Names an installed font may go by, given the name a PDF records for it:
 * the PostScript name as it is, and the spelled-out full name
 * ("LiberationSerif-Bold" -> "Liberation Serif Bold").
 */
export function installedFontNames(pdfFontName) {
  const name = cleanPdfFontName(pdfFontName).replace(/["\\]/g, "");
  if (!name) return [];
  const spelledOut = name.replace(/[-,_]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
  return [...new Set([name, name.replace(/,/g, "-"), spelledOut])];
}

/** Call `callback` each time a substitute font becomes available, so text can be measured again. */
export function onSubstituteFontLoaded(callback) {
  onLoaded = callback;
}

/**
 * Helvetica is not installed on Windows or Linux, and macOS ships it in a
 * collection file the export cannot embed, so it always ends at the bundled font.
 */
const NEVER_EMBEDDED = /^helvetica$/i;

/**
 * The CSS family that stands in for a text object's font when that lacks
 * letters, registered on first use; null where fonts cannot be registered.
 * The browser loads the font once some text uses the family.
 */
export function substituteFontFamily(object) {
  const fontName = cleanPdfFontName(object.fontRawName) || object.fontFamily || "";
  if (!fontName || typeof FontFace !== "function" || typeof document === "undefined") return null;
  const bold = isBoldText(object);
  const italic = isItalicText(object);
  const family = `${FAMILY_PREFIX}${normalizedFontKey(fontName)}-${bold ? "bold" : "regular"}${italic ? "-italic" : ""}`;
  if (registered.has(family)) return family;

  // Installed fonts are only an option where the export can read them too.
  const installed = typeof window.queryLocalFonts === "function" && !NEVER_EMBEDDED.test(fontName)
    ? installedFontNames(fontName).map((name) => `local("${name}")`)
    : [];
  const kind = genericFontFamily(object) === "serif" ? "serif" : "sans";
  const sources = [...installed, `url("${fallbackFontUrl({ family: kind, bold, italic })}")`];
  // Declared with its real weight and slant so the browser never fakes either on top.
  const face = new FontFace(family, sources.join(", "), {
    weight: bold ? "700" : "400",
    style: italic ? "italic" : "normal",
  });
  registered.set(family, face);
  document.fonts.add(face);
  face.loaded.then(() => onLoaded?.(family), () => {});
  return family;
}
