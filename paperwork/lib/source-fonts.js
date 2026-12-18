/**
 * Reusing the source PDF's own fonts, exactly as the source used them.
 *
 * Most PDFs embed only a subset of each font, and frequently without a usable
 * Unicode character map, so "embed the font program again and ask it for the
 * glyph of this character" fails for anything not produced by a few specific
 * tools. The source document itself, however, shows which character code
 * paints which character in each font. This module records that from PDF.js
 * (`collectSourceGlyphs`), finds the matching font dictionaries with PDF-lib
 * (`readSourceFonts`), and draws text by copying a dictionary into the output
 * unchanged and emitting the original character codes
 * (`createSourceGlyphFont`).
 *
 * That reproduces the original glyphs for any font type and encoding. It can
 * only draw characters that already occur somewhere in the document in that
 * font; anything else is left to the other fonts in `export-fonts.js`.
 */

import { normalizedFontKey } from "./fonts.js";
import { advanceUnits, createTextPainter, gapAfterWord, wordGapUnits } from "./pdf-text.js";

/** Advance, in 1/1000 em, for a space in a font that never painted one. */
const DEFAULT_SPACE_ADVANCE = 260;
/** The most advance (thousandths of an em) a glyph painted over the one before it may have to count as an accent. */
const ACCENT_ADVANCE = 50;
/** How many glyphs back a ligature may reach when text is matched to glyphs. */
const MAX_LIGATURE_LOOKBACK = 3;
/** How deep to follow form XObjects when looking for font resources. */
const MAX_RESOURCE_DEPTH = 8;

/**
 * Key identifying one font of a document. Unlike `normalizedFontKey` it keeps
 * the subset tag, because two subsets of the same font assign their character
 * codes independently.
 */
export const fontIdentityKey = (name) => String(name || "").replace(/[^a-z0-9+]/gi, "").toLowerCase();

/**
 * Text detection puts this (U+034F COMBINING GRAPHEME JOINER, which shows
 * nothing) before a glyph that the PDF painted as an accent over the glyph
 * before it, whatever text the PDF gives that accent.
 */
export const ACCENT_MARK = "\u034f";

const isWhitespace = (character) => /\s/u.test(character);
/** Invisible format characters (zero-width space, joiners, direction marks) and the accent mark draw nothing. */
const isInvisible = (character) => /\p{Cf}/u.test(character) || character === ACCENT_MARK;

/**
 * The characters PDF.js spells out when it extracts text (ligatures and other
 * presentation forms, the micro and ohm signs, odd spaces), copied from its
 * `normalizeUnicode`. Text read from the PDF contains the spelled-out form,
 * which therefore has to lead back to the glyph.
 */
const SPELLED_OUT_BY_PDFJS = new RegExp(
  "([\\u00a0\\u00b5\\u037e\\u0eb3\\u2000-\\u200a\\u202f\\u2126\\ufb00-\\ufb04\\ufb06\\ufb20-\\ufb36\\ufb38-\\ufb3c\\ufb3e"
  + "\\ufb40\\ufb41\\ufb43\\ufb44\\ufb46-\\ufba1\\ufba4-\\ufba9\\ufbae-\\ufbb1\\ufbd3-\\ufbdc\\ufbde-\\ufbe7\\ufbea-\\ufbf8"
  + "\\ufbfc\\ufbfd\\ufc00-\\ufc5d\\ufc64-\\ufcf1\\ufcf5-\\ufd3d\\ufd88\\ufdf4\\ufdfa\\ufdfb\\ufe71\\ufe77\\ufe79\\ufe7b\\ufe7d]+)"
  + "|(\\ufb05+)",
  "gu",
);

const spellingInExtractedText = (unicode) => unicode.replaceAll(SPELLED_OUT_BY_PDFJS, (match, compatible) => (
  compatible ? compatible.normalize("NFKC") : match.replaceAll("\ufb05", "\u017ft")
));

/**
 * Create the function that splits text into the glyphs of one font, as
 * recorded by `collectSourceGlyphs`.
 *
 * `match(text, onMissing)` returns one entry per drawn glyph: `{ code, width }`,
 * or `null` for whitespace the font has no glyph for (drawn as a gap).
 * Invisible format characters without a glyph are left out, and `onMissing`
 * is called with every other character that cannot be drawn.
 *
 * A glyph's own spelling always wins. `compatibility` holds the spellings
 * text extraction reports instead ("fi" for an "ﬁ" ligature glyph) and is
 * only a fallback for text nothing else matches. It must not hold other
 * compatibility spellings: "№" spells out as "No" and would take over the
 * "No" of "Nokia" wherever the font lacks a plain "N".
 */
export function createGlyphMatcher({ glyphs, compatibility = new Map() }, maximumCode = Infinity) {
  /** A glyph is usable when all of its codes fit the font's code size. */
  const usable = (glyph) => glyph && glyph.code < maximumCode && !(glyph.accent?.code >= maximumCode);
  const lengthsOf = (map) => [...new Set([...map.keys()].map((key) => key.length))].sort((first, second) => second - first);
  const tables = [[glyphs, lengthsOf(glyphs)], [compatibility, lengthsOf(compatibility)]];

  const longestMatch = (text, index) => {
    for (const [map, lengths] of tables) {
      for (const length of lengths) {
        const glyph = map.get(text.slice(index, index + length));
        if (usable(glyph)) return { glyph, length };
      }
    }
    return null;
  };

  /**
   * A compatibility glyph that covers the character at `index` together with
   * up to `MAX_LIGATURE_LOOKBACK` glyphs matched just before it: the "ﬁ" of a
   * font that painted "f" on its own but "i" only inside that ligature.
   */
  const ligatureOver = (text, index, starts) => {
    for (let back = 1; back <= Math.min(MAX_LIGATURE_LOOKBACK, starts.length); back += 1) {
      const start = starts[starts.length - back];
      for (const length of tables[1][1]) {
        if (start + length <= index) break;
        const glyph = compatibility.get(text.slice(start, start + length));
        if (usable(glyph)) return { glyph, back, start, end: start + length };
      }
    }
    return null;
  };

  return function match(text, onMissing) {
    const runs = [];
    /** Where in `text` each run starts. */
    const starts = [];
    for (let index = 0; index < text.length;) {
      const found = longestMatch(text, index);
      if (found) {
        runs.push(found.glyph);
        starts.push(index);
        index += found.length;
        continue;
      }
      const character = String.fromCodePoint(text.codePointAt(index));
      const ligature = isWhitespace(character) || isInvisible(character) ? null : ligatureOver(text, index, starts);
      if (ligature) {
        runs.length -= ligature.back;
        starts.length -= ligature.back;
        runs.push(ligature.glyph);
        starts.push(ligature.start);
        index = ligature.end;
        continue;
      }
      if (isWhitespace(character)) {
        runs.push(null);
        starts.push(index);
      } else if (!isInvisible(character)) {
        onMissing?.(character);
      }
      index += character.length;
    }
    return runs;
  };
}

/**
 * Record, for every font in the document, which character code paints which
 * text. Returns `Map<fontIdentityKey, { glyphs, compatibility, fontCount }>`.
 * `glyphs` maps a string (usually one character, more for ligatures) to
 * `{ code, width }`, `compatibility` does the same for the compatibility
 * spellings of those strings (see `createGlyphMatcher`), and `fontCount` is
 * how many distinct fonts share the name.
 */
export async function collectSourceGlyphs(pdfDocumentProxy, pdfjsLib) {
  const { OPS } = pdfjsLib;
  const pushOperations = new Set([OPS.save, OPS.paintFormXObjectBegin, OPS.beginGroup]);
  const popOperations = new Set([OPS.restore, OPS.paintFormXObjectEnd, OPS.endGroup]);
  const tables = new Map();
  /** PDF.js font id -> table, or null when the font's name is unknown. */
  const tableByFontId = new Map();

  const tableFor = (page, fontId) => {
    if (!tableByFontId.has(fontId)) {
      let name = "";
      try {
        name = page.commonObjs.get(fontId)?.name || "";
      } catch {
        name = "";
      }
      const key = fontIdentityKey(name);
      let table = null;
      if (key) {
        table = tables.get(key) ?? { glyphs: new Map(), compatibility: new Map(), fontCount: 0 };
        table.fontCount += 1;
        tables.set(key, table);
      }
      tableByFontId.set(fontId, table);
    }
    return tableByFontId.get(fontId);
  };

  const addGlyph = (table, glyph) => {
    const { unicode, originalCharCode: code, width } = glyph;
    if (typeof unicode !== "string" || !unicode || !Number.isInteger(code) || code < 0) return;
    const entry = { code, width: Number.isFinite(width) ? width : 0 };
    const composed = unicode.normalize("NFC");
    for (const spelling of [unicode, composed]) {
      const known = spelling ? table.glyphs.get(spelling) : null;
      // An accent painted over another glyph can carry the text of a mark
      // that takes room (LibreOffice gives some the text ","): the real one
      // is the glyph for that text.
      const takesRoom = (glyph) => glyph.width > ACCENT_ADVANCE;
      if (spelling && (!known || (!known.accent && !takesRoom(known) && takesRoom(entry)))) {
        table.glyphs.set(spelling, entry);
      }
    }
    // Extracted text spells ligatures and similar glyphs out; see `createGlyphMatcher`.
    const spelledOut = spellingInExtractedText(unicode);
    if (spelledOut !== unicode && spelledOut !== composed && !table.compatibility.has(spelledOut)) {
      table.compatibility.set(spelledOut, entry);
    }
  };

  /** Accents painted over the glyph before them, and how often each base glyph appeared at all. */
  const accented = [];
  const baseUses = new Map();
  const countUse = (table, glyph) => {
    const key = `${glyph.originalCharCode}`;
    if (!baseUses.has(table)) baseUses.set(table, new Map());
    const uses = baseUses.get(table);
    uses.set(key, (uses.get(key) || 0) + 1);
  };

  for (let pageNumber = 1; pageNumber <= pdfDocumentProxy.numPages; pageNumber += 1) {
    const page = await pdfDocumentProxy.getPage(pageNumber);
    const operatorList = await page.getOperatorList();
    // The current font is part of the graphics state, so it is saved and restored with it.
    const stack = [];
    let table = null;
    for (let index = 0; index < operatorList.fnArray.length; index += 1) {
      const operation = operatorList.fnArray[index];
      const args = operatorList.argsArray[index];
      if (pushOperations.has(operation)) {
        stack.push(table);
      } else if (popOperations.has(operation)) {
        if (stack.length) table = stack.pop();
      } else if (operation === OPS.setFont) {
        table = tableFor(page, args?.[0]);
      } else if (operation === OPS.showText && table) {
        let previous = null;
        let back = 0;
        for (const glyph of args?.[0] || []) {
          if (typeof glyph === "number") {
            back += glyph;
            continue;
          }
          if (!glyph || typeof glyph !== "object") continue;
          addGlyph(table, glyph);
          countUse(table, glyph);
          if (previous && isOverlaidAccent(glyph, back)) accented.push({ table, base: previous, accent: glyph, back });
          previous = glyph;
          back = 0;
        }
      }
    }
  }
  addAccentedGlyphs(accented, baseUses);
  return tables;
}

/**
 * Whether `glyph`, painted after a move back by `back` thousandths of an em,
 * is an accent placed over the glyph before it. Some producers build letters
 * a font lacks that way (LibreOffice: "ồ" as "ô", a move back, and a grave
 * accent). Such an accent is no letter, digit, or space, and takes no room
 * of its own. Punctuation pulled back by kerning or condensed spacing ("Р."
 * or "У,") does take room, and stays what it is.
 */
export const isOverlaidAccent = (glyph, back) => (
  back > 0
  && (Number(glyph.width) || 0) <= ACCENT_ADVANCE
  && !/[\p{L}\p{N}]/u.test(glyph.unicode || "")
  && !(glyph.unicode && !glyph.unicode.trim())
  && !glyph.isSpace
);

/**
 * Register letters built from a base glyph and an accent (see
 * `isOverlaidAccent`) as glyphs of their own. Drawn, they repeat the
 * source: the base glyph, the move back, the accent. They are found under
 * the text PDF.js gives for the pair and, where the base glyph never
 * appears without that accent and the accent has no text (the base glyph's
 * own text then stands for the whole letter), under the base glyph's text
 * too.
 */
function addAccentedGlyphs(accented, baseUses) {
  const pairs = new Map();
  for (const { table, base, accent, back } of accented) {
    const key = `${base.originalCharCode}:${accent.originalCharCode}`;
    if (!pairs.has(table)) pairs.set(table, new Map());
    const pair = pairs.get(table).get(key) ?? { base, accent, backs: [], count: 0 };
    pair.backs.push(back);
    pair.count += 1;
    pairs.get(table).set(key, pair);
  }
  for (const [table, tablePairs] of pairs) {
    for (const { base, accent, backs, count } of tablePairs.values()) {
      if (!Number.isInteger(base.originalCharCode) || !Number.isInteger(accent.originalCharCode)) continue;
      const back = backs.sort((first, second) => first - second)[Math.floor(backs.length / 2)];
      const baseWidth = Number(base.width) || 0;
      const accentWidth = Number(accent.width) || 0;
      // Under the text of the pair, the pen ends after the accent, as in the source.
      const pair = {
        code: base.originalCharCode,
        width: baseWidth - back + accentWidth,
        accent: { code: accent.originalCharCode, back, after: 0 },
      };
      // Under the base glyph's own text, the pen goes back to the end of the
      // base glyph: the letter is as wide as the text PDF.js measured for it.
      const letter = { ...pair, width: baseWidth, accent: { ...pair.accent, after: back - accentWidth } };
      const baseText = base.unicode || "";
      const pairText = baseText + (accent.unicode || "");
      const accentText = accent.unicode || "";
      const spellings = [baseText + ACCENT_MARK + accentText, baseText.normalize("NFC") + ACCENT_MARK + accentText];
      // A combining accent comes out of text extraction composed with its
      // letter, and a control character cannot be typed; any other text
      // (a comma, an apostrophe) is only the accent where it is marked.
      if (/^[\p{M}\p{C}]+$/u.test(accentText)) spellings.push(pairText, pairText.normalize("NFC"));
      if (baseText) {
        for (const spelling of spellings) {
          if (!table.glyphs.has(spelling)) table.glyphs.set(spelling, pair);
        }
      }
      // The accent alone, where text detection gave it an item of its own.
      // An accent without text never gets the mark, which must not stand for it.
      const accentAlone = ACCENT_MARK + accentText;
      if (accentText && !table.glyphs.has(accentAlone)) {
        table.glyphs.set(accentAlone, { code: accent.originalCharCode, width: Number(accent.width) || 0 });
      }
      // An accent with text of its own has its own place in the extracted
      // text: next to the letter (the pair above) or in an item of its own,
      // drawn by itself. Only an accent without text leaves the base glyph's
      // text to stand for the whole letter.
      const alwaysAccented = baseUses.get(table)?.get(`${base.originalCharCode}`) === count;
      if (!accent.unicode && alwaysAccented && table.glyphs.get(baseText)?.code === base.originalCharCode) {
        table.glyphs.set(baseText, letter);
        const composed = baseText.normalize("NFC");
        if (table.glyphs.get(composed)?.code === base.originalCharCode) table.glyphs.set(composed, letter);
      }
    }
  }
}

/** Yield every font dictionary reachable from the pages' resources, once each. */
function* fontDictionaries(sourcePdf, PDFLib) {
  const { PDFName, PDFDict } = PDFLib;
  const fontName = PDFName.of("Font");
  const xObjectName = PDFName.of("XObject");
  const resourcesName = PDFName.of("Resources");
  const seenResources = new Set();
  const seenFonts = new Set();

  function* visit(resources, depth) {
    if (!resources || seenResources.has(resources) || depth > MAX_RESOURCE_DEPTH) return;
    seenResources.add(resources);

    const entriesOf = (name) => {
      try {
        return resources.lookupMaybe(name, PDFDict)?.entries() ?? [];
      } catch {
        return [];
      }
    };
    for (const [, value] of entriesOf(fontName)) {
      const font = sourcePdf.context.lookup(value);
      if (!(font instanceof PDFDict) || seenFonts.has(font)) continue;
      seenFonts.add(font);
      yield font;
    }
    for (const [, value] of entriesOf(xObjectName)) {
      const dictionary = sourcePdf.context.lookup(value)?.dict;
      if (!(dictionary instanceof PDFDict)) continue;
      let nested = null;
      try {
        nested = dictionary.lookupMaybe(resourcesName, PDFDict);
      } catch {
        nested = null;
      }
      yield* visit(nested, depth + 1);
    }
  }

  for (const page of sourcePdf.getPages()) {
    let resources = null;
    try {
      resources = page.node.Resources();
    } catch {
      resources = null;
    }
    yield* visit(resources, 0);
  }
}

const decodedName = (name) => (name?.decodeText ? name.decodeText() : String(name || "").replace(/^\//, ""));

/** The `BaseFont` name of a font dictionary, e.g. "ABCDEF+TimesNewRomanPSMT". */
export const decodedFontName = (font, PDFLib) => decodedName(font.get(PDFLib.PDFName.of("BaseFont")));

/**
 * How many bytes one character code takes in this font's content-stream
 * strings, or 0 for fonts whose strings this module does not write (Type 3,
 * and composite fonts with anything but the horizontal identity encoding).
 */
function bytesPerCharacterCode(font, PDFLib) {
  const { PDFName } = PDFLib;
  const subtype = font.get(PDFName.of("Subtype"));
  if (subtype === PDFName.of("Type3")) return 0;
  if (subtype !== PDFName.of("Type0")) return 1;
  return font.get(PDFName.of("Encoding")) === PDFName.of("Identity-H") ? 2 : 0;
}

/** The embedded font file of a font dictionary, if it has one. */
function fontProgram(descriptor, PDFLib) {
  const { PDFName, PDFRawStream } = PDFLib;
  for (const fileKey of ["FontFile2", "FontFile3", "FontFile"]) {
    const stream = descriptor.lookupMaybe(PDFName.of(fileKey), PDFRawStream);
    if (stream) return new Uint8Array(PDFLib.decodePDFRawStream(stream).decode());
  }
  return null;
}

/**
 * Describe the fonts of a PDF-lib document.
 *
 * `dictionaries` maps a `fontIdentityKey` to `{ dictionary, bytesPerCode }`;
 * `dictionary` is null when several different fonts share that name, since
 * their character codes cannot be told apart. `programs` maps a
 * `normalizedFontKey` to the bytes of an embedded font file.
 */
export function readSourceFonts(sourcePdf, PDFLib) {
  const { PDFName, PDFDict, PDFArray } = PDFLib;
  const dictionaries = new Map();
  const programs = new Map();

  for (const font of fontDictionaries(sourcePdf, PDFLib)) {
    try {
      const descendants = font.lookupMaybe(PDFName.of("DescendantFonts"), PDFArray);
      const descriptorOwner = descendants ? descendants.lookup(0, PDFDict) : font;
      const descriptor = descriptorOwner.lookupMaybe(PDFName.of("FontDescriptor"), PDFDict);
      const names = [font.get(PDFName.of("BaseFont")), descriptor?.get(PDFName.of("FontName"))]
        .map(decodedName)
        .filter(Boolean);

      const entry = { dictionary: font, bytesPerCode: bytesPerCharacterCode(font, PDFLib) };
      for (const key of new Set(names.map(fontIdentityKey))) {
        const existing = dictionaries.get(key);
        if (existing && existing.dictionary !== font) existing.dictionary = null;
        else if (!existing) dictionaries.set(key, entry);
      }

      const programKey = normalizedFontKey(names[0]);
      if (descriptor && programKey && !programs.has(programKey)) {
        const bytes = fontProgram(descriptor, PDFLib);
        if (bytes) programs.set(programKey, bytes);
      }
    } catch (error) {
      console.warn("Could not read a font of the source PDF", error);
    }
  }
  return { dictionaries, programs };
}

/**
 * A font that draws with a font dictionary copied from the source PDF.
 *
 * @param {object} options
 * @param {object} options.output PDF-lib document being built
 * @param {object} options.PDFLib
 * @param {object} options.copier PDF-lib object copier from the source to the output document
 * @param {object} options.dictionary the font dictionary in the source document
 * @param {number} options.bytesPerCode 1 for simple fonts, 2 for identity-encoded composite fonts
 * @param {Map<string, { code: number, width: number }>} options.glyphs
 * @param {Map<string, { code: number, width: number }>} [options.compatibility] see `createGlyphMatcher`
 * @param {string} options.name
 */
export function createSourceGlyphFont({ output, PDFLib, copier, dictionary, bytesPerCode, glyphs, compatibility, name }) {
  const maximumCode = 256 ** bytesPerCode;
  const layout = createGlyphMatcher({ glyphs, compatibility }, maximumCode);
  const spaceAdvance = glyphs.get(" ")?.width || DEFAULT_SPACE_ADVANCE;
  const spaceGlyph = glyphs.get(" ");
  const paintText = createTextPainter(output, PDFLib);
  /** The copied dictionary; created on first use so unused fonts are not carried over. */
  let reference = null;
  const fontKeyByPage = new WeakMap();

  const fontKeyFor = (pdfPage) => {
    if (!fontKeyByPage.has(pdfPage)) {
      reference ??= output.context.register(copier.copy(dictionary));
      fontKeyByPage.set(pdfPage, pdfPage.node.newFontDictionary("SourceFont", reference));
    }
    return fontKeyByPage.get(pdfPage);
  };

  return {
    name,
    kind: "source",

    /** Characters of `text` this font has no glyph for. */
    unsupportedCharacters(text) {
      const missing = [];
      layout(text, (character) => missing.push(character));
      return missing;
    },

    /**
     * Width of `text` at `size`, with `characterSpacing` (points) after every
     * glyph and every gap drawn in place of a space, as `drawText` draws it.
     */
    widthOfTextAtSize(text, size, characterSpacing = 0) {
      const glyphs = layout(text);
      const units = glyphs.reduce((sum, glyph) => sum + (glyph ? glyph.width : spaceAdvance), 0);
      // A letter built with an accent is two glyphs, each followed by the spacing.
      const shown = glyphs.reduce((sum, glyph) => sum + (glyph?.accent && !glyph.accent.after ? 2 : 1), 0);
      return units * size / 1000 + characterSpacing * shown;
    },

    /**
     * Draw one line of text with its baseline starting at (`x`, `y`).
     * `wordSpacing` widens every space by that many points, and
     * `characterSpacing` is added after every character. `spaceGaps` (see
     * `gapAfterWord`) replaces spaces with gaps of a given width.
     */
    drawText(pdfPage, text, {
      x = 0, y = 0, size, color, opacity = 1, wordSpacing = 0, characterSpacing = 0, spaceGaps,
    }) {
      const { PDFHexString } = PDFLib;
      const wordGap = wordGapUnits(wordSpacing, size);
      // Character spacing follows every code shown; a gap standing for a space gets it too.
      const spacingGap = advanceUnits(characterSpacing, size);
      const pieces = [];
      let codes = "";
      const flush = () => {
        if (codes) pieces.push(PDFHexString.of(codes));
        codes = "";
      };
      const hex = (code) => code.toString(16).padStart(bytesPerCode * 2, "0");
      const addCode = (glyph) => {
        codes += hex(glyph.code);
        if (!glyph.accent) return;
        // A letter built from a base glyph and an accent moved back over it.
        // The accent is one more glyph followed by the character spacing,
        // which a letter that keeps its own width takes back.
        addGap(-glyph.accent.back);
        codes += hex(glyph.accent.code);
        if (glyph.accent.after) addGap(glyph.accent.after - spacingGap);
      };
      const addGap = (units) => {
        flush();
        pieces.push(units);
      };

      const words = text.split(" ");
      words.forEach((word, index) => {
        for (const glyph of layout(word)) {
          if (glyph) addCode(glyph);
          else addGap(spaceAdvance + spacingGap);
        }
        if (index === words.length - 1) return;
        const gap = gapAfterWord(spaceGaps, index, characterSpacing, size);
        if (gap !== null) {
          addGap(gap);
          return;
        }
        // The space between two words: the font's own space if it has one, with any extra after it.
        if (spaceGlyph && spaceGlyph.code < maximumCode) {
          addCode(spaceGlyph);
          if (wordGap) addGap(wordGap);
        } else {
          addGap(spaceAdvance + wordGap + spacingGap);
        }
      });
      flush();
      paintText(pdfPage, { fontKey: fontKeyFor(pdfPage), pieces, x, y, size, color, opacity, characterSpacing });
    },
  };
}
