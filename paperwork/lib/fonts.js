/** Font-name helpers shared by text extraction and export. */

/** Strip the six-letter subset tag PDF producers prepend ("ABCDEF+Arial" -> "Arial"). */
export function cleanPdfFontName(rawName) {
  return String(rawName || "").replace(/^[A-Z]{6}\+/, "");
}

/** Comparison key for a font name: no subset tag, punctuation, or case. */
export function normalizedFontKey(name) {
  return cleanPdfFontName(name).replace(/[^a-z0-9]/gi, "").toLowerCase();
}

const MONOSPACE_NAMES = /mono|courier|consol|menlo|typewriter|fixed/i;
const SANS_NAMES = /sans|arial|helvetica|verdana|tahoma|calibri|segoe|roboto|gothic|grotesk|inter\b/i;
const SERIF_NAMES = /serif|times|roman|georgia|garamond|cambria|palatino|minion|bookman|charter|century|baskerville|didot|caslon/i;

function classifyFontName(name) {
  if (!name) return null;
  if (MONOSPACE_NAMES.test(name)) return "mono";
  if (SANS_NAMES.test(name)) return "sans";
  if (SERIF_NAMES.test(name)) return "serif";
  return null;
}

/**
 * Classify a text object's font as "serif", "sans", or "mono" so a substitute
 * at least has the same character. The PDF font name decides; the CSS family
 * (which reflects the PDF's own serif/monospace flags) is the tie-breaker.
 */
export function genericFontFamily(object) {
  return classifyFontName(cleanPdfFontName(object?.fontRawName))
    ?? classifyFontName(object?.fontFamily)
    ?? "sans";
}

/** Characters of the standard PDF fonts' encoding (WinAnsi) beyond Latin-1. */
const WIN_ANSI_EXTRAS = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");

/**
 * Whether the standard PDF fonts (Helvetica, Times, Courier) can draw
 * `text`. They cover Western European languages only: no Cyrillic, Greek,
 * or Vietnamese.
 */
export function fitsStandardFontEncoding(text) {
  for (const character of String(text ?? "")) {
    const code = character.codePointAt(0);
    const printable = (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff);
    if (!printable && !/[\s\p{Cf}\u034f]/u.test(character) && !WIN_ANSI_EXTRAS.has(character)) return false;
  }
  return true;
}

/** The names of the standard PDF text fonts, which every PDF reader supplies itself. */
const STANDARD_FONT_NAMES = /^(helvetica|times|courier)(-(roman|bold|italic|oblique|bolditalic|boldoblique))?$/i;

/** Whether a PDF font name is one of the standard fonts (Helvetica, Times-Roman, Courier, and their styles). */
export const isStandardFontName = (name) => STANDARD_FONT_NAMES.test(cleanPdfFontName(name));

/**
 * The name under which a font is likely installed on a computer, for a PDF
 * font name or a CSS family: the standard Times and Courier are Times New
 * Roman and Courier New there.
 */
export function installedFontName(name) {
  const clean = cleanPdfFontName(name);
  if (!isStandardFontName(clean)) return clean;
  if (/^times/i.test(clean)) return "Times New Roman";
  if (/^courier/i.test(clean)) return "Courier New";
  return "Helvetica";
}

const CSS_GENERIC_FAMILIES = { sans: "sans-serif", serif: "serif", mono: "monospace" };

/** The CSS generic family to fall back to when a text object's own font is unavailable. */
export const cssGenericFamily = (object) => CSS_GENERIC_FAMILIES[genericFontFamily(object)];
