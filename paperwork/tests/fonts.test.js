import assert from "node:assert/strict";
import { test } from "node:test";

import {
  fitsStandardFontEncoding,
  genericFontFamily,
  installedFontName,
  isStandardFontName,
  normalizedFontKey,
} from "../lib/fonts.js";
import {
  collectSourceGlyphs,
  createGlyphMatcher,
  createSourceGlyphFont,
  fontIdentityKey,
} from "../lib/source-fonts.js";
import { findLocalFont } from "../src/local-fonts.js";
import { installedFontNames } from "../src/preview-fonts.js";

/** Just enough of PDF-lib to record what a source-glyph font writes. */
function fakePdfLib() {
  const operator = (name) => (...args) => ({ name, args });
  return {
    PDFHexString: { of: (hex) => `<${hex}>` },
    PDFNumber: { of: (value) => value },
    PDFOperator: { of: (name, args) => ({ name, args }) },
    PDFOperatorNames: { ShowTextAdjusted: "TJ" },
    beginText: operator("BT"),
    endText: operator("ET"),
    setFillingColor: operator("rg"),
    setFontAndSize: operator("Tf"),
    moveText: operator("Td"),
    setGraphicsState: operator("gs"),
    setCharacterSpacing: operator("Tc"),
  };
}

function sourceFont(glyphs, bytesPerCode = 1, compatibility = {}) {
  const copies = [];
  const font = createSourceGlyphFont({
    output: { context: { register: (object) => ({ ref: object }), obj: (value) => value } },
    PDFLib: fakePdfLib(),
    copier: { copy: (dictionary) => { copies.push(dictionary); return dictionary; } },
    dictionary: { name: "source font dictionary" },
    bytesPerCode,
    glyphs: new Map(Object.entries(glyphs)),
    compatibility: new Map(Object.entries(compatibility)),
    name: "Test",
  });
  return { font, copies };
}

function fakePage() {
  const operators = [];
  return {
    operators,
    node: { newFontDictionary: () => "/F1", newExtGState: () => "/GS1" },
    pushOperators: (...added) => operators.push(...added),
  };
}

test("font identity keeps the subset tag, the comparison key drops it", () => {
  assert.equal(fontIdentityKey("ABCDEF+Times-New Roman,Bold"), "abcdef+timesnewromanbold");
  assert.notEqual(fontIdentityKey("ABCDEF+Arial"), fontIdentityKey("GHIJKL+Arial"));
  assert.equal(normalizedFontKey("ABCDEF+Arial"), normalizedFontKey("GHIJKL+Arial"));
});

test("fonts are classified by name, then by the PDF's own flags", () => {
  assert.equal(genericFontFamily({ fontRawName: "ABCDEF+TimesNewRomanPS-BoldMT" }), "serif");
  assert.equal(genericFontFamily({ fontRawName: "LiberationSerif-Italic" }), "serif");
  assert.equal(genericFontFamily({ fontRawName: "LiberationSans" }), "sans");
  assert.equal(genericFontFamily({ fontRawName: "ArialMT", fontFamily: "serif" }), "sans");
  assert.equal(genericFontFamily({ fontRawName: "CourierNewPSMT" }), "mono");
  assert.equal(genericFontFamily({ fontRawName: "XYZ123", fontFamily: "serif" }), "serif");
  assert.equal(genericFontFamily({ fontRawName: "XYZ123" }), "sans");
  assert.equal(genericFontFamily({}), "sans");
});

test("a source font draws text with the document's own character codes", () => {
  const { font, copies } = sourceFont({ "П": { code: 1, width: 700 }, "р": { code: 2, width: 500 }, " ": { code: 3, width: 250 } });
  const page = fakePage();
  font.drawText(page, "Пр р", { x: 5, y: 7, size: 12, color: "black" });

  const show = page.operators.find((operator) => operator.name === "TJ");
  assert.deepEqual(show.args, [["<01020302>"]]);
  assert.deepEqual(page.operators.map((operator) => operator.name), ["BT", "rg", "Tf", "Td", "TJ", "ET"]);
  assert.deepEqual(page.operators.find((operator) => operator.name === "Td").args, [5, 7]);
  assert.equal(font.widthOfTextAtSize("Пр р", 10), (700 + 500 + 250 + 500) / 100);

  // The dictionary is copied into the output once, however often it is used.
  font.drawText(page, "р", { size: 12, color: "black" });
  font.drawText(fakePage(), "р", { size: 12, color: "black" });
  assert.equal(copies.length, 1);
});

test("identity-encoded fonts use two-byte codes", () => {
  const { font } = sourceFont({ "Д": { code: 965, width: 688 } }, 2);
  const page = fakePage();
  font.drawText(page, "Д", { size: 12, color: "black" });
  assert.deepEqual(page.operators.find((operator) => operator.name === "TJ").args, [["<03c5>"]]);
});

test("a space the font never painted becomes a gap, not a missing character", () => {
  const { font } = sourceFont({ a: { code: 65, width: 500 } });
  assert.deepEqual(font.unsupportedCharacters("a a"), []);
  const page = fakePage();
  font.drawText(page, "a a", { size: 12, color: "black" });
  assert.deepEqual(page.operators.find((operator) => operator.name === "TJ").args, [["<41>", -260, "<41>"]]);
  assert.equal(font.widthOfTextAtSize("a a", 1000), 1260);
});

test("characters the document never used in that font are reported", () => {
  const { font } = sourceFont({ a: { code: 65, width: 500 }, "ﬁ": { code: 66, width: 550 }, fi: { code: 66, width: 550 } });
  assert.deepEqual(font.unsupportedCharacters("afia"), []);
  assert.deepEqual(font.unsupportedCharacters("aЩb"), ["Щ", "b"]);
  // The ligature glyph is preferred over spelling it out.
  const page = fakePage();
  font.drawText(page, "fi", { size: 12, color: "black" });
  assert.deepEqual(page.operators.find((operator) => operator.name === "TJ").args, [["<42>"]]);
});

test("codes that do not fit the font's code size are not used", () => {
  const { font } = sourceFont({ a: { code: 300, width: 500 } });
  assert.deepEqual(font.unsupportedCharacters("a"), ["a"]);
});

test("translucent text sets a graphics state", () => {
  const { font } = sourceFont({ a: { code: 65, width: 500 } });
  const page = fakePage();
  font.drawText(page, "a", { size: 12, color: "black", opacity: 0.5 });
  assert.equal(page.operators[0].name, "gs");
});

test("installed fonts are matched by PostScript name, full name, then family and style", () => {
  const fonts = [
    { postscriptName: "TimesNewRomanPSMT", fullName: "Times New Roman", family: "Times New Roman", style: "Regular" },
    { postscriptName: "TimesNewRomanPS-BoldMT", fullName: "Times New Roman Bold", family: "Times New Roman", style: "Bold" },
    { postscriptName: "TimesNewRomanPS-ItalicMT", fullName: "Times New Roman Italic", family: "Times New Roman", style: "Italic" },
    { postscriptName: "ArialMT", fullName: "Arial", family: "Arial", style: "Regular" },
    { postscriptName: "Arial-BoldMT", fullName: "Arial Bold", family: "Arial", style: "Bold" },
  ];
  const find = (name, bold = false, italic = false) => findLocalFont(fonts, { name, bold, italic })?.postscriptName ?? null;

  assert.equal(find("TimesNewRomanPS-BoldMT", true), "TimesNewRomanPS-BoldMT");
  assert.equal(find("Times New Roman"), "TimesNewRomanPSMT");
  assert.equal(find("TimesNewRoman,Italic", false, true), "TimesNewRomanPS-ItalicMT");
  assert.equal(find("Arial", true), "Arial-BoldMT");
  assert.equal(find("Arial", true, true), null);
  // A face filed under "Regular" whose name the PDF treats as bold is still that face.
  fonts.push({ postscriptName: "Arial-Black", fullName: "Arial Black", family: "Arial Black", style: "Regular" });
  assert.equal(find("Arial-Black", true), "Arial-Black");
  // ...but a styled match is preferred over the bare PostScript name.
  assert.equal(find("ArialMT", true), "Arial-BoldMT");
  // A family whose name contains a style word is still found in other styles.
  assert.equal(find("Times New Roman", true), "TimesNewRomanPS-BoldMT");
  assert.equal(find("Times New Roman", false, true), "TimesNewRomanPS-ItalicMT");
  assert.equal(find("Calibri"), null);
  assert.equal(find(""), null);
});

test("standard PDF fonts cover Western text only", () => {
  assert.equal(fitsStandardFontEncoding("Café – “quoted”, 10 €\nnext line"), true);
  assert.equal(fitsStandardFontEncoding("Привет"), false);
  // The mark detection puts before an overlaid accent needs no glyph.
  assert.equal(fitsStandardFontEncoding("Ho\u034f, Ha"), true);
  assert.equal(fitsStandardFontEncoding("Nguyễn"), false);
  assert.equal(fitsStandardFontEncoding(""), true);
});

test("a PDF font name is looked up among installed fonts under its usual spellings", () => {
  assert.deepEqual(installedFontNames("ABCDEF+LiberationSerif-Bold"), ["LiberationSerif-Bold", "Liberation Serif Bold"]);
  assert.deepEqual(installedFontNames("Arial,Bold"), ["Arial,Bold", "Arial-Bold", "Arial Bold"]);
  assert.deepEqual(installedFontNames("Times New Roman"), ["Times New Roman"]);
  assert.deepEqual(installedFontNames("Times-Roman", { bold: true }), ["Times New Roman Bold", "Times New Roman"]);
  assert.deepEqual(installedFontNames("Arial-BoldMT", { bold: true }), ["Arial-BoldMT", "Arial Bold MT"]);
  assert.deepEqual(installedFontNames(""), []);
});

test("standard PDF font names are recognised and mapped to what is installed", () => {
  assert.equal(isStandardFontName("Helvetica"), true);
  assert.equal(isStandardFontName("ABCDEF+Times-BoldItalic"), true);
  assert.equal(isStandardFontName("Courier-Oblique"), true);
  assert.equal(isStandardFontName("Times New Roman"), false);
  assert.equal(isStandardFontName("HelveticaNeue-Bold"), false);
  assert.equal(installedFontName("Times-Roman"), "Times New Roman");
  assert.equal(installedFontName("Courier"), "Courier New");
  assert.equal(installedFontName("ABCDEF+LiberationSerif-Bold"), "LiberationSerif-Bold");
});

test("a glyph's compatibility spelling never takes over other text", () => {
  // "№" spells out as "No" and "™" as "TM"; both used to replace those letters everywhere.
  const glyphs = { N: { code: 1, width: 700 }, o: { code: 2, width: 500 }, "№": { code: 3, width: 900 }, k: { code: 4, width: 500 } };
  const { font } = sourceFont(glyphs, 1, { No: glyphs["№"] });
  const page = fakePage();
  font.drawText(page, "№ Nok", { size: 10, color: "black" });
  assert.deepEqual(page.operators.find((operator) => operator.name === "TJ").args, [["<03>", -260, "<010204>"]]);
  assert.equal(font.widthOfTextAtSize("No", 10), 12);
});

test("a ligature glyph draws letters the font never painted on their own", () => {
  const ligature = { code: 9, width: 550 };
  const match = createGlyphMatcher({
    glyphs: new Map(Object.entries({ f: { code: 1, width: 300 }, a: { code: 2, width: 500 }, "ﬁ": ligature, "ﬃ": { code: 8, width: 800 } })),
    compatibility: new Map(Object.entries({ fi: ligature, ffi: { code: 8, width: 800 } })),
  });
  const codes = (text) => {
    const missing = [];
    return [match(text, (character) => missing.push(character)).map((glyph) => glyph?.code ?? null), missing];
  };
  assert.deepEqual(codes("fa"), [[1, 2], []]);
  assert.deepEqual(codes("afia"), [[2, 9, 2], []]);
  assert.deepEqual(codes("affia"), [[2, 1, 9, 2], []]);
  assert.deepEqual(codes("aﬃa"), [[2, 8, 2], []]);
  assert.deepEqual(codes("ai"), [[2], ["i"]]);
});

test("invisible characters and odd spaces need no glyph in a source font", () => {
  const { font } = sourceFont({ a: { code: 65, width: 500 } });
  assert.deepEqual(font.unsupportedCharacters("a\u200ba\u2009a\u202fa"), []);
  const page = fakePage();
  font.drawText(page, "a\u200ba\u2009a", { size: 10, color: "black" });
  assert.deepEqual(page.operators.find((operator) => operator.name === "TJ").args, [["<4141>", -260, "<41>"]]);
});

/** A PDF.js document proxy with one page that shows `glyphs` in one font. */
function fakePdfJsDocument(fontName, glyphs) {
  const OPS = { save: 1, restore: 2, setFont: 3, showText: 4, paintFormXObjectBegin: 5, paintFormXObjectEnd: 6, beginGroup: 7, endGroup: 8 };
  const page = {
    commonObjs: { get: () => ({ name: fontName }) },
    getOperatorList: async () => ({ fnArray: [OPS.setFont, OPS.showText], argsArray: [["f1", 12], [glyphs]] }),
  };
  return { pdfjsLib: { OPS }, document: { numPages: 1, getPage: async () => page } };
}

test("only spellings that text extraction produces lead back to a glyph", async () => {
  const glyph = (unicode, originalCharCode) => ({ unicode, originalCharCode, width: 500 });
  const { pdfjsLib, document } = fakePdfJsDocument("ABCDEF+Serif", [
    glyph("№", 1), glyph("o", 2), glyph("k", 3), glyph("ﬁ", 4), glyph("²", 5), glyph("…", 6), glyph("™", 7), glyph("µ", 8),
  ]);
  const table = (await collectSourceGlyphs(document, pdfjsLib)).get("abcdef+serif");
  // PDF.js spells out the ligature and the micro sign, and nothing else here.
  assert.deepEqual([...table.compatibility.keys()], ["fi", "μ"]);

  const match = createGlyphMatcher(table);
  const missingIn = (text) => {
    const missing = [];
    match(text, (character) => missing.push(character));
    return missing;
  };
  // No plain "N", "2", "." or "T" in this font: the lookalike glyphs must not stand in for them.
  assert.deepEqual(missingIn("Nok"), ["N"]);
  assert.deepEqual(missingIn("25"), ["2", "5"]);
  assert.deepEqual(missingIn("..."), [".", ".", "."]);
  assert.deepEqual(missingIn("TM"), ["T", "M"]);
  assert.deepEqual(missingIn("№ok fi μ"), []);
});

test("a source font widens the gaps between words on request", () => {
  const withSpace = sourceFont({ a: { code: 65, width: 500 }, " ": { code: 32, width: 250 } }).font;
  const page = fakePage();
  withSpace.drawText(page, "a a", { size: 10, color: "black", wordSpacing: 2 });
  // The font's own space stays in the text, followed by 2pt = 200 thousandths at size 10.
  assert.deepEqual(page.operators.find((operator) => operator.name === "TJ").args, [["<4120>", -200, "<41>"]]);

  const withoutSpace = sourceFont({ a: { code: 65, width: 500 } }).font;
  const other = fakePage();
  withoutSpace.drawText(other, "a a", { size: 10, color: "black", wordSpacing: 2 });
  assert.deepEqual(other.operators.find((operator) => operator.name === "TJ").args, [["<41>", -460, "<41>"]]);
});

test("a gap standing for a space takes the letter spacing a glyph would get", () => {
  const { font } = sourceFont({ a: { code: 65, width: 500 } });
  // Two letters and a gap, each followed by 1pt: 2 * 5 + 2.6 (gap) + 3 * 1.
  assert.ok(Math.abs(font.widthOfTextAtSize("a a", 10, 1) - 15.6) < 1e-9);
  const page = fakePage();
  font.drawText(page, "a a", { size: 10, color: "black", characterSpacing: 1 });
  // The gap is 260 for the missing space plus 100 for the spacing a glyph would have had.
  assert.deepEqual(page.operators.find((operator) => operator.name === "TJ").args, [["<41>", -360, "<41>"]]);
  assert.deepEqual(page.operators.filter((operator) => operator.name === "Tc").map((operator) => operator.args[0]), [1, 0]);
});

test("a letter painted as a base glyph with an accent moved back over it is drawn the same way", async () => {
  const glyph = (unicode, originalCharCode, width) => ({ unicode, originalCharCode, width });
  const { pdfjsLib, document } = fakePdfJsDocument("ABCDEF+Serif", [
    // "o" with a combining grave drawn over it, then "n", then "o" on its own.
    glyph("o", 2, 500), 250, glyph("\u0300", 3, 0), glyph("n", 4, 550), glyph("o", 2, 500),
    // "Ô" that only ever appears with an accent the PDF gives no text.
    glyph("Ô", 5, 600), 400, glyph("", 6, 0),
    // "Р." kerned together: the period takes room, so it is no accent.
    glyph("Р", 7, 650), 189, glyph(".", 8, 278),
  ]);
  const table = (await collectSourceGlyphs(document, pdfjsLib)).get("abcdef+serif");
  const font = createSourceGlyphFont({
    output: { context: { register: (object) => ({ ref: object }), obj: (value) => value } },
    PDFLib: fakePdfLib(),
    copier: { copy: (dictionary) => dictionary },
    dictionary: {},
    bytesPerCode: 1,
    glyphs: table.glyphs,
    compatibility: table.compatibility,
    name: "Test",
  });
  const shown = (text) => {
    const page = fakePage();
    font.drawText(page, text, { size: 10, color: "black" });
    return page.operators.find((operator) => operator.name === "TJ").args[0];
  };
  // Text extraction composes the accent with its letter; both spellings find the pair.
  assert.deepEqual(shown("òn"), ["<02>", 250, "<0304>"]);
  assert.deepEqual(shown("o\u0300n"), ["<02>", 250, "<0304>"]);
  assert.equal(font.widthOfTextAtSize("òn", 10), (500 - 250 + 550) / 100);
  // The letter is still there on its own.
  assert.deepEqual(shown("on"), ["<0204>"]);
  // The base glyph's text stands for the whole letter: the accent is drawn
  // and the pen goes back to the end of the base glyph.
  assert.deepEqual(shown("Ôn"), ["<05>", 400, "<06>", -400, "<04>"]);
  assert.equal(font.widthOfTextAtSize("Ôn", 10), (600 + 550) / 100);
  // Kerned punctuation changes nothing about the letter before it.
  assert.deepEqual(shown("Р"), ["<07>"]);
  assert.deepEqual(shown("Р."), ["<0708>"]);
});

test("gaps the source left between words are drawn as they were, others as spaces", () => {
  const { font } = sourceFont({ a: { code: 65, width: 500 }, " ": { code: 32, width: 250 } });
  const shown = (options) => {
    const page = fakePage();
    font.drawText(page, "a a a", { size: 10, color: "black", ...options });
    return page.operators.find((operator) => operator.name === "TJ").args[0];
  };
  // Half an em after the first word, an ordinary space after the second.
  assert.deepEqual(shown({ spaceGaps: [0.5, null] }), ["<41>", -500, "<412041>"]);
  // The gap is measured from the end of the letter, letter spacing included.
  assert.deepEqual(shown({ spaceGaps: [0.5, null], characterSpacing: 1 }), ["<41>", -400, "<412041>"]);
});

test("a mark painted as an accent does not stand for the punctuation it is named after", async () => {
  const glyph = (unicode, originalCharCode, width) => ({ unicode, originalCharCode, width });
  const { pdfjsLib, document } = fakePdfJsDocument("ABCDEF+Serif", [
    glyph("ô", 1, 480), 139, glyph(",", 2, 0), glyph("a", 3, 500), glyph(",", 4, 250),
  ]);
  const table = (await collectSourceGlyphs(document, pdfjsLib)).get("abcdef+serif");
  assert.equal(table.glyphs.get(",").code, 4);
  // "ô," is a letter and a comma; only the marked text is the accented letter.
  assert.equal(table.glyphs.get("ô,"), undefined);
  assert.equal(table.glyphs.get("ô\u034f,").accent.code, 2);
  // The accent alone, as detection gives it when it is an item of its own.
  assert.equal(table.glyphs.get("\u034f,").code, 2);

  const font = createSourceGlyphFont({
    output: { context: { register: (object) => ({ ref: object }), obj: (value) => value } },
    PDFLib: fakePdfLib(),
    copier: { copy: (dictionary) => dictionary },
    dictionary: {},
    bytesPerCode: 1,
    glyphs: table.glyphs,
    compatibility: table.compatibility,
    name: "Test",
  });
  const shown = (text) => {
    const page = fakePage();
    font.drawText(page, text, { size: 10, color: "black" });
    return page.operators.find((operator) => operator.name === "TJ").args[0];
  };
  assert.deepEqual(shown("ô,a"), ["<010403>"]);
  assert.deepEqual(shown("ô\u034f,a"), ["<01>", 139, "<0203>"]);
  assert.deepEqual(font.unsupportedCharacters("ô\u034f,a"), []);
});
