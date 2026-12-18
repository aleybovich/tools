/**
 * Font selection for export.
 *
 * Every piece of text is drawn with the first of these that has glyphs for
 * all of its characters:
 *   1. the font program embedded in the source PDF under the same name,
 *   2. the matching standard Helvetica variant (Latin-1 text only),
 *   3. a bundled Unicode fallback font, when the caller supplies one.
 * Characters that none of them can draw are replaced, and the caller is told.
 */

import { normalizedFontKey } from "./fonts.js";

/** Shortest font-name key that may be matched by substring rather than exactly. */
const MIN_FUZZY_KEY_LENGTH = 5;
const REPLACEMENT_CHARACTER = "?";

const isBold = (object) => Number(object.fontWeight) >= 600;
const isItalic = (object) => object.fontStyle === "italic" || object.fontStyle === "oblique";

/** Collect the font programs embedded in a PDF-lib document, keyed by normalised font name. */
export function embeddedFontPrograms(sourcePdf, PDFLib) {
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
        const key = normalizedFontKey(String(font.get(baseFontName) || "").replace(/^\//, ""));
        if (!key || programs.has(key)) continue;
        const descendants = font.lookupMaybe(descendantsName, PDFArray);
        const descriptorOwner = descendants ? descendants.lookup(0, PDFDict) : font;
        const descriptor = descriptorOwner.lookupMaybe(descriptorName, PDFDict);
        if (!descriptor) continue;
        let stream = null;
        for (const fileKey of ["FontFile2", "FontFile3", "FontFile"]) {
          stream = descriptor.lookupMaybe(PDFName.of(fileKey), PDFRawStream);
          if (stream) break;
        }
        if (!stream) continue;
        programs.set(key, new Uint8Array(PDFLib.decodePDFRawStream(stream).decode()));
      } catch (error) {
        console.warn("Could not reuse an embedded PDF font", error);
      }
    }
  }
  return programs;
}

function findProgramKey(programKeys, requested) {
  if (!requested) return null;
  if (programKeys.includes(requested)) return requested;
  if (requested.length < MIN_FUZZY_KEY_LENGTH) return null;
  return programKeys.find((key) => (
    key.length >= MIN_FUZZY_KEY_LENGTH && (key.includes(requested) || requested.includes(key))
  )) ?? null;
}

function standardFontName(object, PDFLib) {
  const { StandardFonts } = PDFLib;
  if (isBold(object) && isItalic(object)) return StandardFonts.HelveticaBoldOblique;
  if (isBold(object)) return StandardFonts.HelveticaBold;
  if (isItalic(object)) return StandardFonts.HelveticaOblique;
  return StandardFonts.Helvetica;
}

/**
 * Create the font resolver for one export.
 *
 * @param {object} options
 * @param {object} options.output PDF-lib document being built
 * @param {Map<string, Uint8Array>} options.programs embedded font programs from the source PDF
 * @param {object} options.PDFLib
 * @param {(variant: "regular" | "bold") => Promise<Uint8Array | null>} [options.loadFallbackFont]
 * @param {(warning: object) => void} [options.onWarning]
 */
export function createExportFontResolver({ output, programs, PDFLib, loadFallbackFont, onWarning }) {
  const programKeys = [...programs.keys()];
  /** Cache key -> Promise<{ font, supports(text) } | null> */
  const candidates = new Map();
  const replacedCharacters = new Set();

  const cached = (key, create) => {
    if (!candidates.has(key)) {
      candidates.set(key, create().catch((error) => {
        console.warn(`Font ${key} is unavailable for export`, error);
        return null;
      }));
    }
    return candidates.get(key);
  };

  /** A font embedded from a program; it supports exactly the code points in its character map. */
  const customCandidate = async (bytes, options) => {
    const font = await output.embedFont(bytes, options);
    const characterSet = new Set(font.getCharacterSet());
    return {
      font,
      supportsCharacter: (character) => characterSet.has(character.codePointAt(0)),
    };
  };

  /** A standard font; it supports whatever its single-byte encoding accepts. */
  const standardCandidate = async (name) => {
    const font = await output.embedFont(name);
    return {
      font,
      supportsCharacter: (character) => {
        try {
          font.encodeText(character);
          return true;
        } catch {
          return false;
        }
      },
    };
  };

  const candidatesFor = (object) => {
    const list = [];
    const programKey = findProgramKey(programKeys, normalizedFontKey(object.fontRawName || object.fontFamily || ""));
    if (programKey) {
      list.push(cached(`embedded:${programKey}`, () => customCandidate(programs.get(programKey), { subset: false })));
    }
    const standardName = standardFontName(object, PDFLib);
    list.push(cached(`standard:${standardName}`, () => standardCandidate(standardName)));
    if (loadFallbackFont) {
      const variant = isBold(object) ? "bold" : "regular";
      list.push(cached(`fallback:${variant}`, async () => {
        const bytes = await loadFallbackFont(variant);
        return bytes ? customCandidate(bytes, { subset: true }) : null;
      }));
    }
    return list;
  };

  const drawableCharacters = (text) => [...text].filter((character) => !/\s/u.test(character));

  /**
   * Choose a font for `text` in the style of `object`.
   * Returns `{ font, text }`; `text` differs from the input only when some
   * characters had to be replaced because no font can draw them.
   */
  return async function resolveFont(object, text) {
    const characters = drawableCharacters(text);
    let best = null;
    let bestMissing = Infinity;
    for (const pending of candidatesFor(object)) {
      const candidate = await pending;
      if (!candidate) continue;
      const missing = characters.filter((character) => !candidate.supportsCharacter(character)).length;
      if (missing === 0) return { font: candidate.font, text };
      if (missing < bestMissing) {
        best = candidate;
        bestMissing = missing;
      }
    }
    if (!best) throw new Error("No font is available for export");

    const replaced = [...text].map((character) => {
      if (/\s/u.test(character) || best.supportsCharacter(character)) return character;
      replacedCharacters.add(character);
      return REPLACEMENT_CHARACTER;
    }).join("");
    onWarning?.({ type: "unsupported-characters", characters: [...replacedCharacters] });
    return { font: best.font, text: replaced };
  };
}
