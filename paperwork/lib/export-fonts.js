/**
 * Font selection for export.
 *
 * Every piece of text is drawn with the first of these that has glyphs for
 * all of its characters:
 *   1. the source PDF's own font, used exactly as the source used it
 *      (see `source-fonts.js`); this covers every character that already
 *      occurs in the document in that font;
 *   2. the font program embedded in the source, addressed by Unicode, which
 *      can reach further glyphs when the producer kept them;
 *   3. the font of the same name installed on the user's computer, when the
 *      caller can supply it; this is the full font the subset was cut from;
 *   4. the standard PDF font of the same kind (Helvetica, Times, Courier),
 *      for text those can encode;
 *   5. a bundled Unicode font of the same kind, weight, and slant.
 * Characters that none of them can draw are replaced, and the caller is told.
 * The caller is also told whenever text ends up in a different typeface
 * (4 or 5). The choice is made per text object, so one object never mixes
 * fonts.
 *
 * The fonts returned share one small interface: `name`, `kind`,
 * `widthOfTextAtSize(text, size)` and `drawText(pdfPage, text, options)`.
 * Only fonts that end up drawing something are embedded in the output.
 */

import { cleanPdfFontName, genericFontFamily, installedFontName, isStandardFontName, normalizedFontKey } from "./fonts.js";
import { advanceUnits, createTextPainter, gapAfterWord, wordGapUnits } from "./pdf-text.js";
import { createSourceGlyphFont, decodedFontName, fontIdentityKey } from "./source-fonts.js";

const REPLACEMENT_CHARACTER = "?";

const isBold = (object) => Number(object.fontWeight) >= 600;
const isItalic = (object) => object.fontStyle === "italic" || object.fontStyle === "oblique";
/** Whitespace and invisible format characters need no glyph. */
const needsGlyph = (character) => !/[\s\p{Cf}\u034f]/u.test(character);

/** Words in a font name that say nothing about which face of the family it is. */
const NEUTRAL_NAME_WORDS = /regular|roman|book|normal|psmt|mt|ps/g;

/**
 * The embedded font file for a font name: the same name, or one that differs
 * only in neutral words ("ArialMT" for "Arial"). Anything looser would hand
 * regular text the bold italic face of its family.
 */
function findProgramKey(programKeys, requested) {
  if (!requested) return null;
  if (programKeys.includes(requested)) return requested;
  const face = requested.replace(NEUTRAL_NAME_WORDS, "");
  if (!face) return null;
  return programKeys.find((key) => key.replace(NEUTRAL_NAME_WORDS, "") === face) ?? null;
}

/** Text that is not in a font of its own (an added plain box, a table) or names a standard PDF font. */
const asksForStandardFont = (object) => !object.fontRawName || isStandardFontName(object.fontRawName);

/** The standard PDF font closest to an object's font. */
function standardFontName(object, PDFLib) {
  const { StandardFonts } = PDFLib;
  const variants = {
    sans: ["Helvetica", "HelveticaBold", "HelveticaOblique", "HelveticaBoldOblique"],
    serif: ["TimesRoman", "TimesRomanBold", "TimesRomanItalic", "TimesRomanBoldItalic"],
    mono: ["Courier", "CourierBold", "CourierOblique", "CourierBoldOblique"],
  }[genericFontFamily(object)];
  return StandardFonts[variants[(isBold(object) ? 1 : 0) + (isItalic(object) ? 2 : 0)]];
}

/**
 * Whether a glyph of a fontkit font draws anything. TrueType outlines are
 * checked through the glyph index, without decoding the glyph: decoding a
 * composite makes fontkit cache its components without their characters,
 * which later corrupts the text-extraction map PDF-lib writes for the font.
 */
function hasOutline(program, glyph) {
  if (!glyph || glyph.id === 0) return false;
  const offsets = program.loca?.offsets;
  if (offsets) return offsets[glyph.id + 1] > offsets[glyph.id];
  return glyph.path.commands.length > 0;
}

/**
 * Whether a font file's character map can be trusted to mean Unicode.
 * Subsets written by PDF producers often carry only a symbol or legacy map,
 * where asking for a character returns some unrelated glyph.
 */
function hasUnicodeCharacterMap(program) {
  try {
    return Boolean(program?.cmap?.tables?.some(({ platformID, encodingID }) => (
      platformID === 0 || (platformID === 3 && (encodingID === 1 || encodingID === 10))
    )));
  } catch {
    return false;
  }
}

/**
 * Check an embedded font file against what the document shows: in an
 * identity-encoded font the character code is the glyph number, so the
 * file's character map must lead to the same glyphs the document painted.
 */
function agreesWithPaintedGlyphs(program, glyphs) {
  const MINIMUM_AGREEMENT = 0.9;
  let checked = 0;
  let agreeing = 0;
  for (const [text, { code }] of glyphs) {
    if ([...text].length !== 1 || /\s/u.test(text)) continue;
    checked += 1;
    try {
      if (program.glyphForCodePoint(text.codePointAt(0)).id === code) agreeing += 1;
    } catch {
      // Counts as a disagreement.
    }
  }
  return checked === 0 || agreeing / checked >= MINIMUM_AGREEMENT;
}

/** Whether a font's licensing flags allow embedding it in a document at all. */
function mayBeEmbedded(program) {
  const RESTRICTED_LICENSE = 0x0002;
  let flags = 0;
  try {
    flags = Number(program?.["OS/2"]?.fsType) || 0;
  } catch {
    flags = 0;
  }
  // Restricted applies only when it is the sole permission bit set.
  return (flags & 0x000f) !== RESTRICTED_LICENSE;
}

/**
 * Glyph substitutions to leave out when PDF-lib lays out text, so that every
 * character is drawn with exactly the glyph the font's character map names.
 *
 * Fonts may replace a letter by its parts (Noto draws "ị" as "i" plus a dot
 * below). The text looks the same, but the text-extraction map PDF-lib
 * writes then names the wrong letters: "i" reads back as "ị" or the other
 * way round, breaking search, copying, and reopening the export. PDF-lib
 * does not apply glyph positioning either way, so nothing visible is lost
 * beyond optional ligatures.
 */
const NO_GLYPH_SUBSTITUTION = Object.fromEntries(
  ["ccmp", "locl", "rlig", "liga", "clig", "calt", "rclt", "dlig", "frac", "numr", "dnom"].map((feature) => [feature, false]),
);

/** Remember the answers of a per-character predicate. */
function memoized(predicate) {
  const answers = new Map();
  return (character) => {
    if (!answers.has(character)) answers.set(character, predicate(character));
    return answers.get(character);
  };
}

/** Width of a space in a font file that has none, in thousandths of the font size. */
const MISSING_SPACE_ADVANCE = 250;

const charactersWithout = (supports) => (text) => (
  [...text].filter((character) => needsGlyph(character) && !supports(character))
);

/**
 * Wrap a PDF-lib font in the interface shared with source-glyph fonts.
 *
 * Characters that need no glyph are not checked when a font is chosen, but
 * PDF-lib cannot draw the ones the font lacks: a standard font throws on a
 * thin or narrow no-break space, a font file draws its "missing" box. Such
 * spaces become ordinary spaces and invisible characters are left out,
 * even where the font maps them: fontkit draws such a character with the
 * space glyph, a visible gap. `hasCharacter` tells which characters the font
 * has. A font file without
 * even an ordinary space gets a gap of `MISSING_SPACE_ADVANCE` instead.
 */
function pdfLibFont(font, kind, hasCharacter, paintText) {
  const hasSpace = hasCharacter(" ");
  const fontKeyByPage = new WeakMap();
  const fontKeyFor = (pdfPage) => {
    if (!fontKeyByPage.has(pdfPage)) fontKeyByPage.set(pdfPage, pdfPage.node.newFontDictionary(font.name, font.ref));
    return fontKeyByPage.get(pdfPage);
  };
  const drawable = (text) => {
    let result = "";
    for (const character of text) {
      if (needsGlyph(character)) result += character;
      else if (/\s/u.test(character)) result += hasCharacter(character) ? character : " ";
    }
    return result;
  };
  return {
    name: font.name,
    kind,
    /**
     * Width of `text` at `size`, with `characterSpacing` (points) after every
     * character drawn, a space drawn as a gap included, as `drawText` draws it.
     */
    widthOfTextAtSize(text, size, characterSpacing = 0) {
      const line = drawable(text);
      const spacing = characterSpacing * [...line].length;
      if (hasSpace) return font.widthOfTextAtSize(line, size) + spacing;
      const words = line.split(" ");
      const gaps = (words.length - 1) * MISSING_SPACE_ADVANCE * size / 1000;
      return words.reduce((sum, word) => sum + (word ? font.widthOfTextAtSize(word, size) : 0), gaps + spacing);
    },
    /**
     * Draw one line of text with its baseline starting at (`x`, `y`).
     * `wordSpacing` widens every space by that many points, and
     * `characterSpacing` is added after every character.
     */
    drawText(pdfPage, text, {
      x = 0, y = 0, size, color, opacity = 1, wordSpacing = 0, characterSpacing = 0, spaceGaps,
    }) {
      const line = drawable(text);
      if (!line) return;
      const wordGap = wordGapUnits(wordSpacing, size);
      const pieces = [];
      if (wordGap || !hasSpace || spaceGaps) {
        // Each word goes out with the space after it (or a gap in its place), followed by the extra gap.
        const words = line.split(" ");
        words.forEach((word, index) => {
          const last = index === words.length - 1;
          const ownGap = last ? null : gapAfterWord(spaceGaps, index, characterSpacing, size);
          const shown = last || !hasSpace || ownGap !== null ? word : `${word} `;
          if (shown) pieces.push(font.encodeText(shown));
          if (last) return;
          if (ownGap !== null) {
            pieces.push(ownGap);
            return;
          }
          // A gap standing for a space also takes the spacing a space glyph would get.
          const gap = wordGap + (hasSpace ? 0 : MISSING_SPACE_ADVANCE + advanceUnits(characterSpacing, size));
          if (gap) pieces.push(gap);
        });
      } else {
        pieces.push(font.encodeText(line));
      }
      paintText(pdfPage, { fontKey: fontKeyFor(pdfPage), pieces, x, y, size, color, opacity, characterSpacing });
    },
  };
}

/**
 * Create the font resolver for one export.
 *
 * @param {object} options
 * @param {object} options.output PDF-lib document being built
 * @param {object} options.PDFLib
 * @param {object} options.fontkit
 * @param {{ dictionaries: Map, programs: Map }} options.sourceFonts from `readSourceFonts`
 * @param {Map} options.sourceGlyphs from `collectSourceGlyphs`
 * @param {object} [options.copier] PDF-lib object copier from the source to the output document
 * @param {(font: { name: string, bold: boolean, italic: boolean }) => Promise<Uint8Array | null>} [options.loadLocalFont]
 * @param {(font: { family: "sans" | "serif", bold: boolean, italic: boolean }) => Promise<Uint8Array | null>} [options.loadFallbackFont]
 * @param {(warning: object) => void} [options.onWarning]
 */
export function createExportFontResolver({
  output,
  PDFLib,
  fontkit,
  sourceFonts,
  sourceGlyphs,
  copier = null,
  loadLocalFont = null,
  loadFallbackFont = null,
  onWarning = null,
}) {
  const { dictionaries, programs } = sourceFonts;
  const paintText = createTextPainter(output, PDFLib);
  const programKeys = [...programs.keys()];
  /** Cache key -> Promise<candidate | null>; a candidate is `{ kind, unsupportedCharacters(text), use() }`. */
  const candidates = new Map();
  const replacedCharacters = new Set();
  /** "from -> to" -> { from, to } */
  const substitutions = new Map();

  const cached = (key, create) => {
    if (!candidates.has(key)) {
      candidates.set(key, Promise.resolve().then(create).catch((error) => {
        console.warn(`Font ${key} is unavailable for export`, error);
        return null;
      }));
    }
    return candidates.get(key);
  };

  /**
   * A font file. It supports the code points its character map resolves to a
   * real outline: subset fonts often keep the full map while the glyphs
   * outside the subset are empty.
   *
   * The file is inspected here with fontkit and embedded only once some text
   * actually uses it, and then whole: PDF-lib can subset it, but its
   * subsetter silently produces blank glyphs for some fonts, which is far
   * worse than a larger file.
   */
  const customFont = (bytes, kind, isTrustworthy = () => true) => {
    const program = fontkit.create(bytes);
    if (kind === "local" && !mayBeEmbedded(program)) return null;
    if (!isTrustworthy(program)) return null;
    const characterSet = new Set(program.characterSet);
    const supports = memoized((character) => {
      const codePoint = character.codePointAt(0);
      if (!characterSet.has(codePoint)) return false;
      try {
        return hasOutline(program, program.glyphForCodePoint(codePoint));
      } catch {
        return false;
      }
    });
    const hasCharacter = (character) => characterSet.has(character.codePointAt(0));
    let embedded = null;
    return {
      kind,
      unsupportedCharacters: charactersWithout(supports),
      use: () => (embedded ??= output
        .embedFont(bytes, { subset: false, features: NO_GLYPH_SUBSTITUTION })
        .then((font) => pdfLibFont(font, kind, hasCharacter, paintText))),
    };
  };

  /** A standard font; it supports whatever its single-byte encoding accepts. */
  const standardFont = async (name) => {
    const font = await output.embedFont(name);
    const supports = memoized((character) => {
      try {
        font.encodeText(character);
        return true;
      } catch {
        return false;
      }
    });
    const exportFont = pdfLibFont(font, "standard", supports, paintText);
    return { kind: "standard", unsupportedCharacters: charactersWithout(supports), use: async () => exportFont };
  };

  const sourceFont = (identity) => {
    const table = sourceGlyphs.get(identity);
    const entry = dictionaries.get(identity);
    // Two fonts sharing a name assign their character codes independently; do not guess.
    if (!copier || !table || table.fontCount !== 1 || !entry?.dictionary || !entry.bytesPerCode) return null;
    const font = createSourceGlyphFont({
      output,
      PDFLib,
      copier,
      dictionary: entry.dictionary,
      bytesPerCode: entry.bytesPerCode,
      glyphs: table.glyphs,
      compatibility: table.compatibility,
      name: cleanPdfFontName(decodedFontName(entry.dictionary, PDFLib)) || identity,
    });
    return { kind: "source", unsupportedCharacters: font.unsupportedCharacters, use: async () => font };
  };

  /** Whether an embedded font file can be addressed by Unicode without risking wrong glyphs. */
  const isTrustworthyProgram = (program, identity) => {
    if (!hasUnicodeCharacterMap(program)) return false;
    const table = sourceGlyphs.get(identity);
    const isIdentityEncoded = dictionaries.get(identity)?.bytesPerCode === 2;
    return !table || !isIdentityEncoded || agreesWithPaintedGlyphs(program, table.glyphs);
  };

  /** The candidates for an object's font, best first; each is only created when it is reached. */
  const candidatesFor = (object) => {
    const list = [];
    const rawName = object.fontRawName || "";
    const bold = isBold(object);
    const italic = isItalic(object);
    const variant = `${bold ? "bold" : "regular"}${italic ? "-italic" : ""}`;

    const identity = fontIdentityKey(rawName);
    if (identity) list.push(() => cached(`source:${identity}`, () => sourceFont(identity)));

    // Only text in a font of the document may use a font file of the document.
    const programKey = rawName ? findProgramKey(programKeys, normalizedFontKey(rawName)) : null;
    if (programKey) {
      list.push(() => cached(`embedded:${programKey}:${identity}`, () => (
        customFont(programs.get(programKey), "embedded", (program) => isTrustworthyProgram(program, identity))
      )));
    }

    const standardName = standardFontName(object, PDFLib);
    const standard = () => cached(`standard:${standardName}`, () => standardFont(standardName));
    // Text that asks for a standard font gets it wherever that font can draw the text.
    const standardFirst = asksForStandardFont(object);
    if (standardFirst) list.push(standard);

    const localName = installedFontName(rawName || object.fontFamily || "");
    if (loadLocalFont && localName) {
      list.push(() => cached(`local:${normalizedFontKey(localName)}:${variant}`, async () => {
        const bytes = await loadLocalFont({ name: localName, bold, italic });
        return bytes ? customFont(bytes, "local") : null;
      }));
    }
    if (!standardFirst) list.push(standard);

    if (loadFallbackFont) {
      const family = genericFontFamily(object) === "serif" ? "serif" : "sans";
      list.push(() => cached(`fallback:${family}:${variant}`, async () => {
        const bytes = await loadFallbackFont({ family, bold, italic });
        return bytes ? customFont(bytes, "fallback") : null;
      }));
    }
    return list;
  };

  /**
   * Note that text is being drawn in a different typeface than it asks for.
   * The installed copy of the same font does not count, nor does the
   * standard font standing in for itself.
   */
  const reportSubstitution = (object, font) => {
    if (font.kind === "source" || font.kind === "embedded" || font.kind === "local") return;
    if (font.kind === "standard" && asksForStandardFont(object)) return;
    const from = cleanPdfFontName(object.fontRawName) || object.fontFamily || "";
    const to = font.name;
    if (!from) return;
    if (normalizedFontKey(from) === normalizedFontKey(to)) return;
    const key = `${from} -> ${to}`;
    if (substitutions.has(key)) return;
    substitutions.set(key, { from, to });
    onWarning?.({ type: "substituted-fonts", substitutions: [...substitutions.values()] });
  };

  /**
   * Choose a font for `text` in the style of `object`.
   * Returns `{ font, text }`. `text` is the input or its composed form (text
   * typed as a base letter plus a combining accent), with characters no font
   * can draw replaced. A font file drawn by pdf-lib gets the composed form
   * where it has the letters that way.
   */
  return async function resolveFont(object, text) {
    const spellings = [...new Set([text, text.normalize("NFC")])];
    let best = null;
    let bestMissing = null;
    let bestText = text;
    for (const create of candidatesFor(object)) {
      const candidate = await create();
      if (!candidate) continue;
      // pdf-lib draws combining accents without placing them over their
      // letter, so only the PDF's own glyphs (which may be built that way)
      // take the text as typed before its composed form.
      const order = candidate.kind === "source" || !/\p{M}/u.test(text) ? spellings : [...spellings].reverse();
      for (const spelling of order) {
        const missing = candidate.unsupportedCharacters(spelling);
        if (!missing.length) {
          const font = await candidate.use();
          reportSubstitution(object, font);
          return { font, text: spelling };
        }
        if (!bestMissing || missing.length < bestMissing.length) {
          best = candidate;
          bestMissing = missing;
          bestText = spelling;
        }
      }
    }
    if (!best) throw new Error("No font is available for export");

    const missing = new Set(bestMissing);
    const replacement = best.unsupportedCharacters(REPLACEMENT_CHARACTER).length ? "" : REPLACEMENT_CHARACTER;
    const font = await best.use();
    const replaced = [...bestText].map((character) => {
      if (!missing.has(character)) return character;
      replacedCharacters.add(character);
      return replacement;
    }).join("");
    onWarning?.({ type: "unsupported-characters", characters: [...replacedCharacters] });
    reportSubstitution(object, font);
    return { font, text: replaced };
  };
}
