import assert from "node:assert/strict";
import { test } from "node:test";

import { fitsStandardFontEncoding, genericFontFamily, normalizedFontKey } from "../lib/fonts.js";
import { createSourceGlyphFont, fontIdentityKey } from "../lib/source-fonts.js";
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
  };
}

function sourceFont(glyphs, bytesPerCode = 1) {
  const copies = [];
  const font = createSourceGlyphFont({
    output: { context: { register: (object) => ({ ref: object }), obj: (value) => value } },
    PDFLib: fakePdfLib(),
    copier: { copy: (dictionary) => { copies.push(dictionary); return dictionary; } },
    dictionary: { name: "source font dictionary" },
    bytesPerCode,
    glyphs: new Map(Object.entries(glyphs)),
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
  assert.equal(find("Calibri"), null);
  assert.equal(find(""), null);
});

test("standard PDF fonts cover Western text only", () => {
  assert.equal(fitsStandardFontEncoding("Café – “quoted”, 10 €\nnext line"), true);
  assert.equal(fitsStandardFontEncoding("Привет"), false);
  assert.equal(fitsStandardFontEncoding("Nguyễn"), false);
  assert.equal(fitsStandardFontEncoding(""), true);
});

test("a PDF font name is looked up among installed fonts under its usual spellings", () => {
  assert.deepEqual(installedFontNames("ABCDEF+LiberationSerif-Bold"), ["LiberationSerif-Bold", "Liberation Serif Bold"]);
  assert.deepEqual(installedFontNames("Arial,Bold"), ["Arial,Bold", "Arial-Bold", "Arial Bold"]);
  assert.deepEqual(installedFontNames("Times New Roman"), ["Times New Roman"]);
  assert.deepEqual(installedFontNames(""), []);
});
