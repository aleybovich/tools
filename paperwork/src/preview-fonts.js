/**
 * Editor fonts for letters a PDF's own copy of a font does not contain.
 *
 * The export draws such letters with the installed font of the same name or,
 * failing that, with a bundled Noto face of the same weight and slant. The
 * editor registers one CSS font per document font that resolves the same
 * way, so such text looks, and measures, like the exported result instead of
 * like the browser's default font.
 *
 * This follows the export's order of fonts as far as the editor can know it.
 * It cannot tell that the PDF embeds a font completely (the export then
 * keeps that font), nor that an installed font is one the export refuses (a
 * font collection, or a licence that forbids embedding); the preview differs
 * from the export in typeface there.
 */

import { genericFontFamily, installedFontName, normalizedFontKey } from "../lib/fonts.js";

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
 * ("LiberationSerif-Bold" -> "Liberation Serif Bold"). A name that does not
 * say so itself gets the wanted style appended ("Times New Roman Bold").
 */
export function installedFontNames(fontName, { bold = false, italic = false } = {}) {
  const name = installedFontName(fontName).replace(/["\\]/g, "");
  if (!name) return [];
  const spelledOut = name.replace(/[-,_]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
  const names = [name, name.replace(/,/g, "-"), spelledOut];
  const style = [bold && !/bold|black|heavy/i.test(name) ? "Bold" : "", italic && !/italic|oblique/i.test(name) ? "Italic" : ""]
    .filter(Boolean).join(" ");
  if (style) names.unshift(`${spelledOut} ${style}`);
  return [...new Set(names)];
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

/** Whether the user has refused access to installed fonts; the export then cannot use them. */
let installedFontsRefused = false;
if (typeof navigator !== "undefined") {
  navigator.permissions?.query({ name: "local-fonts" }).then((status) => {
    const update = () => { installedFontsRefused = status.state === "denied"; };
    update();
    status.addEventListener("change", update);
  }).catch(() => {});
}

/** Installed fonts are only an option where the export can read them too. */
const canReadInstalledFonts = () => typeof window.queryLocalFonts === "function" && !installedFontsRefused;

/**
 * The CSS family that shows a text object in the font the export moves it
 * to, registered on first use: the installed font of that name, then, with
 * `bundled`, the bundled font. `bundled` is for text the standard PDF fonts
 * cannot draw; Western text ends at a standard font instead, which needs no
 * substitute here. Null when there is nothing to register. The browser loads
 * the font once some text uses the family.
 */
export function substituteFontFamily(object, { bundled }) {
  const fontName = installedFontName(object.fontRawName || object.fontFamily || "");
  if (!fontName || typeof FontFace !== "function" || typeof document === "undefined") return null;
  const bold = isBoldText(object);
  const italic = isItalicText(object);
  const installed = canReadInstalledFonts() && !NEVER_EMBEDDED.test(fontName)
    ? installedFontNames(fontName, { bold, italic }).map((name) => `local("${name}")`)
    : [];
  const kind = genericFontFamily(object) === "serif" ? "serif" : "sans";
  const sources = [...installed, ...(bundled ? [`url("${fallbackFontUrl({ family: kind, bold, italic })}")`] : [])];
  if (!sources.length) return null;

  const family = [
    `${FAMILY_PREFIX}${normalizedFontKey(fontName)}`,
    bold ? "bold" : "regular",
    ...(italic ? ["italic"] : []),
    ...(installed.length ? ["installed"] : []),
    ...(bundled ? [kind] : []),
  ].join("-");
  if (registered.has(family)) return family;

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
