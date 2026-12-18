import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { inflateSync } from "node:zlib";

import { createExportFontResolver } from "../lib/export-fonts.js";

// The vendored browser builds define globals when run as plain scripts.
const vendorFile = (name) => readFileSync(new URL(`../vendor/${name}`, import.meta.url));
vm.runInThisContext(vendorFile("pdf-lib.min.js").toString("utf8"));
vm.runInThisContext(vendorFile("fontkit.umd.min.js").toString("utf8"));
const { PDFLib, fontkit } = globalThis;

/** The inflated content of every compressed stream of a saved PDF. */
function streamContents(pdf) {
  const contents = [];
  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFLib.PDFRawStream)) continue;
    try {
      contents.push(inflateSync(object.contents).toString("latin1"));
    } catch {
      // Not a compressed stream (the font file itself, for one).
    }
  }
  return contents;
}

const hexToText = (hex) => String.fromCodePoint(...hex.match(/.{4}/g).map((code) => parseInt(code, 16)));

/**
 * Export `text` from a plain text box in the bundled fallback font, then read
 * it back the way a PDF reader does: the glyph numbers on the page, looked
 * up in the font's text-extraction map.
 */
async function exportAndExtract(text) {
  const output = await PDFLib.PDFDocument.create();
  output.registerFontkit(fontkit);
  const resolveFont = createExportFontResolver({
    output,
    PDFLib,
    fontkit,
    sourceFonts: { dictionaries: new Map(), programs: new Map() },
    sourceGlyphs: new Map(),
    loadFallbackFont: async () => new Uint8Array(vendorFile("fonts/NotoSans-Regular.ttf")),
  });
  const { font, text: drawn } = await resolveFont({ type: "text", fontFamily: "Helvetica" }, text);
  assert.equal(font.kind, "fallback");
  font.drawText(output.addPage([300, 100]), drawn, { x: 10, y: 50, size: 12, color: PDFLib.rgb(0, 0, 0) });

  const contents = streamContents(await PDFLib.PDFDocument.load(await output.save({ useObjectStreams: false })));
  const characterMap = new Map();
  for (const [, glyph, characters] of contents.find((content) => content.includes("begincmap")).matchAll(/^<([0-9A-F]{4})> <([0-9A-F]*)>/gim)) {
    characterMap.set(glyph.toUpperCase(), characters ? hexToText(characters) : "");
  }
  const [, shown] = contents.find((content) => content.includes(" TJ")).match(/\[(.*)\] TJ/);
  const glyphs = [...shown.matchAll(/<([0-9A-F]+)>/gi)].map(([, hex]) => hex).join("");
  return glyphs.match(/.{4}/g).map((glyph) => characterMap.get(glyph.toUpperCase())).join("");
}

test("letters a font builds from parts still extract as the letters that were typed", async () => {
  // Noto draws "ị" as "i" plus a dot below unless told not to, which made
  // "ị" read back as "i", or every "i" of the font as "ị".
  assert.equal(await exportAndExtract("Thị i vụ u"), "Thị i vụ u");
  assert.equal(await exportAndExtract("Thị"), "Thị");
  assert.equal(await exportAndExtract("Привет, Щёлочь. Nguyễn Thị Ánh ở Đống Đa"), "Привет, Щёлочь. Nguyễn Thị Ánh ở Đống Đa");
});

test("invisible characters a font file maps are left out, not drawn as spaces", async () => {
  // Noto maps the accent mark (U+034F) and zero-width characters, and fontkit
  // gives them its space glyph: a visible gap, and a space when copied.
  assert.equal(await exportAndExtract("Phố phô\u034f, a\u200bb\u200dc"), "Phố phô, abc");
});

/** A resolver over real PDF-lib with nothing but the given embedded font files of the "source". */
async function resolverWith(programs = new Map()) {
  const output = await PDFLib.PDFDocument.create();
  output.registerFontkit(fontkit);
  const warnings = [];
  const resolveFont = createExportFontResolver({
    output,
    PDFLib,
    fontkit,
    sourceFonts: { dictionaries: new Map(), programs },
    sourceGlyphs: new Map(),
    loadFallbackFont: async () => new Uint8Array(vendorFile("fonts/NotoSans-Regular.ttf")),
    onWarning: (warning) => warnings.push(warning),
  });
  return { output, resolveFont, warnings };
}

test("spaces and invisible characters a standard font lacks do not break the export", async () => {
  const { output, resolveFont } = await resolverWith();
  const text = "Total 1\u2009000\u202f000\u200b\u3000kg";
  const { font, text: drawn } = await resolveFont({ type: "table", fontFamily: "Helvetica" }, text);
  assert.equal(font.kind, "standard");
  assert.ok(font.widthOfTextAtSize(drawn, 10) > 0);
  font.drawText(output.addPage([300, 100]), drawn, { x: 10, y: 50, size: 10, color: PDFLib.rgb(0, 0, 0) });
  await output.save();
});

test("plain text does not borrow another face of a font embedded in the PDF", async () => {
  const boldItalic = new Uint8Array(vendorFile("fonts/NotoSerif-BoldItalic.ttf"));
  const { resolveFont } = await resolverWith(new Map([["timesnewromanpsbolditalicmt", boldItalic]]));
  const plain = await resolveFont({ type: "text", fontFamily: "Times New Roman" }, "Hello world");
  assert.equal(plain.font.kind, "standard");
  // Regular text of that family in the PDF does not get the bold italic file either...
  const regular = await resolveFont({ type: "pdfText", fontRawName: "TimesNewRomanPSMT", fontFamily: "serif" }, "Hello");
  assert.equal(regular.font.kind, "standard");
  // ...while the face itself, under a neutral variation of its name, does.
  const same = await resolveFont({ type: "pdfText", fontRawName: "ABCDEF+TimesNewRomanPS-BoldItalic", fontWeight: 700, fontStyle: "italic" }, "Hello");
  assert.equal(same.font.kind, "embedded");
});

test("every change of typeface is reported, a standard font standing in for itself is not", async () => {
  const { resolveFont, warnings } = await resolverWith();
  await resolveFont({ type: "text", fontFamily: "Helvetica" }, "Hello");
  await resolveFont({ type: "pdfText", fontRawName: "Times-Roman", fontFamily: "Times New Roman" }, "Hello");
  assert.deepEqual(warnings, []);
  await resolveFont({ type: "pdfText", fontRawName: "Times-Roman", fontFamily: "Times New Roman" }, "Привет");
  await resolveFont({ type: "pdfText", fontRawName: "FreeSerif", fontFamily: "serif" }, "Hello");
  assert.deepEqual(warnings.at(-1).substitutions, [
    { from: "Times-Roman", to: "NotoSans-Regular" },
    { from: "FreeSerif", to: "Times-Roman" },
  ]);
});

test("word spacing is written as gaps after the spaces, in every kind of font", async () => {
  const { output, resolveFont } = await resolverWith();
  const page = output.addPage([300, 100]);
  const draw = async (object, text, options = {}) => {
    const { font } = await resolveFont(object, text);
    font.drawText(page, text, { x: 10, y: 50, size: 10, color: PDFLib.rgb(0, 0, 0), ...options });
    return font.kind;
  };
  assert.equal(await draw({ type: "text", fontFamily: "Helvetica" }, "one two three", { wordSpacing: 2 }), "standard");
  assert.equal(await draw({ type: "text", fontFamily: "Helvetica" }, "раз два", { wordSpacing: 1.5 }), "fallback");
  assert.equal(await draw({ type: "text", fontFamily: "Helvetica" }, "no extra gap"), "standard");

  const saved = await PDFLib.PDFDocument.load(await output.save({ useObjectStreams: false }));
  const shown = [...streamContents(saved).find((content) => content.includes(" TJ")).matchAll(/\[(.*)\] TJ/g)]
    .map(([, operands]) => operands.replace(/<[0-9A-F]+>/gi, "<>").trim());
  // 2pt at size 10 is 200 thousandths; TJ numbers are written negated.
  assert.deepEqual(shown, ["<> -200 <> -200 <>", "<> -150 <>", "<>"]);
});

test("gaps the source left between words replace the space, in every kind of font", async () => {
  const { output, resolveFont } = await resolverWith();
  const page = output.addPage([300, 100]);
  for (const text of ["one two three", "раз два три"]) {
    const { font } = await resolveFont({ type: "text", fontFamily: "Helvetica" }, text);
    font.drawText(page, text, { x: 10, y: 50, size: 10, color: PDFLib.rgb(0, 0, 0), spaceGaps: [0.8, null] });
  }
  const saved = await PDFLib.PDFDocument.load(await output.save({ useObjectStreams: false }));
  const shown = [...streamContents(saved).find((content) => content.includes(" TJ")).matchAll(/\[(.*)\] TJ/g)]
    .map(([, operands]) => operands.replace(/<[0-9A-F]+>/gi, "<>").trim());
  // 0.8 em after the first word, written negated; the second space stays a
  // space, in a string of its own with the word after it.
  assert.deepEqual(shown, ["<> -800 <> <>", "<> -800 <> <>"]);
});

test("letter spacing is set for one line of text and set back after it", async () => {
  const { output, resolveFont } = await resolverWith();
  const page = output.addPage([300, 100]);
  for (const text of ["SPACED OUT", "РАЗРЯДКА"]) {
    const { font } = await resolveFont({ type: "text", fontFamily: "Helvetica" }, text);
    font.drawText(page, text, { x: 10, y: 50, size: 10, color: PDFLib.rgb(0, 0, 0), characterSpacing: 1.2 });
  }
  const { font } = await resolveFont({ type: "text", fontFamily: "Helvetica" }, "plain");
  font.drawText(page, "plain", { x: 10, y: 20, size: 10, color: PDFLib.rgb(0, 0, 0) });

  const saved = await PDFLib.PDFDocument.load(await output.save({ useObjectStreams: false }));
  const content = streamContents(saved).find((text) => text.includes(" TJ"));
  const operators = [...content.matchAll(/([\d.]+) Tc|(TJ)/g)].map(([, spacing, shown]) => shown || `Tc ${spacing}`);
  assert.deepEqual(operators, ["Tc 1.2", "TJ", "Tc 0", "Tc 1.2", "TJ", "Tc 0", "TJ"]);
});

test("letter spacing is part of a font file's width, spaces included", async () => {
  const { output, resolveFont } = await resolverWith();
  const { font } = await resolveFont({ type: "text", fontFamily: "Helvetica" }, "мир мир");
  const size = 10;
  const plain = font.widthOfTextAtSize("мир мир", size);
  assert.ok(Math.abs(font.widthOfTextAtSize("мир мир", size, 1) - (plain + 7)) < 1e-9);
  font.drawText(output.addPage([300, 100]), "мир мир", { x: 10, y: 50, size, color: PDFLib.rgb(0, 0, 0) });
  await output.save();
});

test("text typed with combining accents is drawn composed in a font file", async () => {
  const { resolveFont } = await resolverWith();
  const typed = "To\u0302i o\u031b\u0309 nha\u0300";
  const { font, text } = await resolveFont({ type: "text", fontFamily: "Helvetica" }, typed);
  assert.equal(font.kind, "fallback");
  // pdf-lib would leave the accents beside their letters.
  assert.equal(text, typed.normalize("NFC"));
});
