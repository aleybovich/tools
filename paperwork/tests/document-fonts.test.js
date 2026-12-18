import assert from "node:assert/strict";
import { test } from "node:test";

import {
  applyFontChoice,
  collectDocumentFonts,
  copyTextStyle,
  currentFontId,
  findTextStyleSource,
  fontSource,
  missingFontCharacters,
} from "../src/document-fonts.js";

const pdfText = (text, overrides = {}) => ({
  type: "pdfText",
  page: 0,
  x: 50,
  y: 100,
  w: 300,
  h: 14,
  text,
  fontSize: 12,
  fontRawName: "AAAAAA+LiberationSerif",
  fontDisplayName: "LiberationSerif",
  fontFamily: "serif",
  fontWeight: 400,
  fontStyle: "normal",
  fontAscent: 0.89,
  fontDescent: 0.22,
  baselineOffset: 10.8,
  textScaleX: 1,
  color: "#000000",
  ...overrides,
});

const bold = { fontRawName: "BBBBBB+LiberationSerif-Bold", fontDisplayName: "LiberationSerif Bold", fontWeight: 700 };

const page = [
  pdfText("Heading", { y: 40, h: 26, fontSize: 24, baselineOffset: 21.6, ...bold }),
  pdfText("A long paragraph of body text that makes up most of this page.", { y: 100 }),
  pdfText("Another line of body text in the same font and size.", { y: 120 }),
  pdfText("Label:", { y: 300, w: 40, ...bold }),
];

test("document fonts are listed most used first, with readable names", () => {
  const fonts = collectDocumentFonts(page);
  assert.deepEqual(fonts.map((font) => font.label), ["Liberation Serif", "Liberation Serif Bold"]);
  assert.equal(fonts[0].id, "AAAAAA+LiberationSerif");
  assert.equal(fonts[1].weight, 700);
  assert.ok(Math.abs(fonts[0].baseline - 0.9) < 1e-9);
});

test("two subsets of one font can both be chosen", () => {
  const fonts = collectDocumentFonts([
    pdfText("first subset with more text", { fontRawName: "AAAAAA+Arial", fontDisplayName: "Arial" }),
    pdfText("second", { fontRawName: "BBBBBB+Arial", fontDisplayName: "Arial" }),
  ]);
  assert.deepEqual(fonts.map((font) => font.label), ["Arial", "Arial (2)"]);
});

test("a new box on the same line as text takes that text's style, even if other text is closer", () => {
  // Level with "Label:" but far to its right; the long line below reaches closer.
  const objects = [...page, pdfText("A long line right below the label that reaches far to the right.", { y: 316 })];
  assert.equal(findTextStyleSource(objects, 0, { x: 300, y: 305 }).text, "Label:");
});

test("otherwise the nearest text within reach is used", () => {
  assert.equal(findTextStyleSource(page, 0, { x: 60, y: 75 }).text, "Heading");
  assert.equal(findTextStyleSource(page, 0, { x: 60, y: 140 }).text, "Another line of body text in the same font and size.");
});

test("far from any text, the body text of the page decides, then of the document", () => {
  assert.equal(findTextStyleSource(page, 0, { x: 400, y: 700 }).fontRawName, "AAAAAA+LiberationSerif");
  assert.equal(findTextStyleSource(page, 3, { x: 10, y: 10 }).fontRawName, "AAAAAA+LiberationSerif");
  assert.equal(findTextStyleSource([], 0, { x: 10, y: 10 }), null);
});

test("deleted, invisible, and rotated text is not a style source", () => {
  const objects = [
    pdfText("deleted", { deleted: true }),
    pdfText("invisible", { invisible: true }),
    pdfText("rotated", { textRotation: 90 }),
  ];
  assert.equal(findTextStyleSource(objects, 0, { x: 60, y: 105 }), null);
});

test("copying a style sets font, size, and colour but not the line's own spacing", () => {
  const fonts = collectDocumentFonts(page);
  const source = pdfText("Stretched line", { textScaleX: 1.4, color: "#aa0000", fontSize: 18, baselineOffset: 16.2 });
  const target = { type: "text", text: "Type here", fontSize: 16.2, color: "#172033", fontFamily: "Helvetica" };
  copyTextStyle(target, source, { fonts, fontFaces: { "AAAAAA+LiberationSerif": "g_d0_f1" } });

  assert.equal(target.fontRawName, "AAAAAA+LiberationSerif");
  assert.equal(target.fontCssFamily, "g_d0_f1");
  assert.equal(target.usesEmbeddedFont, true);
  assert.equal(target.fontSize, 18);
  assert.equal(target.color, "#aa0000");
  assert.equal(target.textScaleX, 1);
  assert.equal(target.matchedTextStyle, true);
  assert.ok(Math.abs(target.baselineOffset - 16.2) < 1e-9);
});

test("choosing a document font keeps size and colour", () => {
  const fonts = collectDocumentFonts(page);
  const object = { type: "text", text: "x", fontSize: 20, color: "#123456", fontFamily: "Helvetica" };
  assert.equal(currentFontId(object, fonts), "standard:sans");

  assert.equal(applyFontChoice(object, "BBBBBB+LiberationSerif-Bold", { fonts, fontFaces: {} }), true);
  assert.equal(object.fontWeight, 700);
  assert.equal(object.fontSize, 20);
  assert.equal(object.color, "#123456");
  assert.equal(object.usesEmbeddedFont, false);
  assert.ok(Math.abs(object.baselineOffset - 18) < 1e-9);
  assert.equal(currentFontId(object, fonts), "BBBBBB+LiberationSerif-Bold");

  assert.equal(applyFontChoice(object, "no such font", { fonts, fontFaces: {} }), false);
});

test("choosing a standard font turns an added box back into a plain one", () => {
  const fonts = collectDocumentFonts(page);
  const object = { type: "text", text: "x", fontSize: 20, color: "#123456", fontFamily: "Helvetica" };
  applyFontChoice(object, "AAAAAA+LiberationSerif", { fonts, fontFaces: {} });
  applyFontChoice(object, "standard:serif", { fonts, fontFaces: {} });
  assert.deepEqual(object, { type: "text", text: "x", fontSize: 20, color: "#123456", fontFamily: "Times New Roman" });
  assert.equal(currentFontId(object, fonts), "standard:serif");
});

test("PDF text set in a standard font stays PDF text", () => {
  const fonts = collectDocumentFonts(page);
  const object = pdfText("existing", bold);
  applyFontChoice(object, "standard:mono", { fonts, fontFaces: {} });
  assert.equal(object.type, "pdfText");
  assert.equal(object.fontRawName, "Courier");
  assert.equal(object.fontWeight, 400);
  assert.equal(currentFontId(object, fonts), "standard:mono");
});

test("a font from elsewhere is identified by its own name", () => {
  const fonts = collectDocumentFonts(page);
  assert.equal(currentFontId({ type: "text", fontRawName: "ZZZZZZ+Garamond" }, fonts), "ZZZZZZ+Garamond");
});

/** A glyph table as `collectSourceGlyphs` builds it, with one glyph per given character. */
const glyphTable = (characters) => ({
  glyphs: new Map([...characters].map((character, index) => [character, { code: index + 1, width: 500 }])),
  compatibility: new Map(),
  fontCount: 1,
});

test("letters the PDF's copy of a font lacks are listed once, in order", () => {
  const fontGlyphs = new Map([["aaaaaa+liberationserif", glyphTable("abcé")]]);
  assert.deepEqual(missingFontCharacters(pdfText("ab cab é"), fontGlyphs), []);
  assert.deepEqual(missingFontCharacters(pdfText("abЩ dЩ"), fontGlyphs), ["Щ", "d"]);
  // Decomposed input is checked in its composed form.
  assert.deepEqual(missingFontCharacters(pdfText("e\u0301"), fontGlyphs), []);
  // Spaces of any kind and invisible characters need no glyph.
  assert.deepEqual(missingFontCharacters(pdfText("a\u202fb\u200bc"), fontGlyphs), []);
});

test("standard fonts lack everything outside Western text; fonts from elsewhere are not judged", () => {
  const fontGlyphs = new Map([["aaaaaa+liberationserif", glyphTable("a")]]);
  const plain = { type: "text", text: "Привет, café", fontFamily: "Helvetica" };
  assert.equal(fontSource(plain, fontGlyphs), "standard");
  assert.deepEqual(missingFontCharacters(plain, fontGlyphs), ["П", "р", "и", "в", "е", "т"]);
  assert.deepEqual(missingFontCharacters({ ...plain, text: "café 10 €" }, fontGlyphs), []);

  // PDF text switched to a standard font in the Font list.
  const switched = pdfText("Thị", { fontRawName: "Times-Roman" });
  assert.equal(fontSource(switched, fontGlyphs), "standard");
  assert.deepEqual(missingFontCharacters(switched, fontGlyphs), ["ị"]);

  assert.equal(fontSource(pdfText("a"), fontGlyphs), "document");
  const foreign = pdfText("Щ", { fontRawName: "FreeSerif" });
  assert.equal(fontSource(foreign, fontGlyphs), "other");
  assert.deepEqual(missingFontCharacters(foreign, fontGlyphs), []);
});

test("a font's typical scale comes from its unspaced text, or with its spacing", () => {
  const spacedHeading = { ...bold, textScaleX: 1.12, letterSpacing: 0.07 };
  const mixed = collectDocumentFonts([
    pdfText("Г Л А В А", spacedHeading),
    pdfText("Г Л А В А", spacedHeading),
    pdfText("Plain bold", { ...bold, textScaleX: 1.01 }),
  ]);
  assert.equal(mixed[0].scaleX, 1.01);
  assert.equal(mixed[0].letterSpacing, 0);

  const onlySpaced = collectDocumentFonts([pdfText("Г Л А В А", spacedHeading)]);
  assert.equal(onlySpaced[0].scaleX, 1.12);
  assert.equal(onlySpaced[0].letterSpacing, 0.07);
  const box = { type: "text", text: "Новая", fontSize: 12, color: "#000000", x: 0, y: 0, w: 100, h: 20 };
  copyTextStyle(box, pdfText("Г Л А В А", spacedHeading), { fonts: onlySpaced, fontFaces: {} });
  assert.equal(box.textScaleX, 1.12);
  assert.equal(box.letterSpacing, 0.07);
});
