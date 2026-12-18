/**
 * Fonts installed on the user's computer, through the Local Font Access API
 * (Chromium browsers; the user is asked for permission once).
 *
 * A PDF usually carries only the glyphs it used. When an edit needs a letter
 * the embedded subset lacks, the installed font of the same name is the real
 * thing the subset was cut from, so the edited text keeps its typeface.
 */

import { normalizedFontKey } from "../lib/fonts.js";

/** Words in a font name that describe the style rather than the family. */
const STYLE_WORDS = /regular|roman|book|normal|bold|italic|oblique|psmt|mt|ps/g;

const familyKey = (name) => normalizedFontKey(name).replace(STYLE_WORDS, "");
const isBoldStyle = (style) => /bold|black|heavy|semibold|demi/i.test(style || "");
const isItalicStyle = (style) => /italic|oblique/i.test(style || "");

/** A TrueType collection holds several fonts in one file, which the exporter cannot embed. */
function isFontCollection(bytes) {
  return bytes.length > 4 && String.fromCharCode(...bytes.subarray(0, 4)) === "ttcf";
}

/**
 * Pick the installed font a PDF font name refers to: by PostScript name
 * (what PDFs normally record), then full name, then family, each time in the
 * wanted weight and slant, since a name such as "Arial" says nothing about
 * them. Failing that, the face with exactly that PostScript name is taken as
 * it is: "Arial-Black" is one face, whatever style it is filed under.
 */
export function findLocalFont(fonts, { name, bold, italic }) {
  const key = normalizedFontKey(name);
  if (!key) return null;
  const family = familyKey(name);
  const sameStyle = fonts.filter((font) => isBoldStyle(font.style) === bold && isItalicStyle(font.style) === italic);
  return sameStyle.find((font) => normalizedFontKey(font.postscriptName) === key)
    ?? sameStyle.find((font) => normalizedFontKey(font.fullName) === key)
    ?? sameStyle.find((font) => Boolean(family) && normalizedFontKey(font.family) === family)
    ?? fonts.find((font) => normalizedFontKey(font.postscriptName) === key)
    ?? null;
}

/**
 * Create the `loadLocalFont` callback for an export. When `enabled`, the list
 * of installed fonts is requested right away (this needs to happen during a
 * user gesture and may show a permission prompt); if the API is missing or
 * permission is denied the loader simply finds nothing.
 */
export function createLocalFontLoader(enabled) {
  const available = enabled && typeof window.queryLocalFonts === "function"
    ? window.queryLocalFonts().catch(() => [])
    : Promise.resolve([]);

  return async function loadLocalFont(request) {
    const font = findLocalFont(await available, request);
    if (!font) return null;
    const bytes = new Uint8Array(await (await font.blob()).arrayBuffer());
    return isFontCollection(bytes) ? null : bytes;
  };
}
