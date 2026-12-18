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
  const [, glyphs] = contents.find((content) => content.includes(" Tj")).match(/<([0-9A-F]+)> Tj/i);
  return glyphs.match(/.{4}/g).map((glyph) => characterMap.get(glyph.toUpperCase())).join("");
}

test("letters a font builds from parts still extract as the letters that were typed", async () => {
  // Noto draws "ị" as "i" plus a dot below unless told not to, which made
  // "ị" read back as "i", or every "i" of the font as "ị".
  assert.equal(await exportAndExtract("Thị i vụ u"), "Thị i vụ u");
  assert.equal(await exportAndExtract("Thị"), "Thị");
  assert.equal(await exportAndExtract("Привет, Щёлочь. Nguyễn Thị Ánh ở Đống Đa"), "Привет, Щёлочь. Nguyễn Thị Ánh ở Đống Đa");
});
