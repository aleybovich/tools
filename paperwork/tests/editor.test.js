import assert from "node:assert/strict";
import { test } from "node:test";

import { FONT_SIZE_MAX, TEXT_STYLE_PREFIX } from "../src/constants.js";
import { cloneData, sameData } from "../src/history.js";
import { sanitizeProjectObject, sanitizeProjectObjects } from "../src/project-schema.js";
import { state } from "../src/state.js";
import { collapseDetectedRow } from "../src/table-rows.js";
import { applyTextStyle, parseTextStyleDescriptor, textStyleDescriptor } from "../src/text-style.js";
import { base64ToBytes, bytesToBase64 } from "../src/utils/bytes.js";

const PNG = "data:image/png;base64,iVBORw0KGgo=";

test("cloneData copies containers and shares strings", () => {
  const original = [{ id: "a", cells: [["x"]], src: PNG }];
  const copy = cloneData(original);
  assert.deepEqual(copy, original);
  assert.notEqual(copy[0], original[0]);
  assert.notEqual(copy[0].cells[0], original[0].cells[0]);
  copy[0].cells[0][0] = "changed";
  assert.equal(original[0].cells[0][0], "x");
});

test("sameData compares structure, not identity", () => {
  assert.equal(sameData([{ a: 1, b: [1, 2] }], [{ a: 1, b: [1, 2] }]), true);
  assert.equal(sameData([{ a: 1 }], [{ a: 2 }]), false);
  assert.equal(sameData([{ a: 1 }], [{ a: 1, b: undefined }]), false);
  assert.equal(sameData([1, 2], [1, 2, 3]), false);
  assert.equal(sameData({ 0: "a" }, ["a"]), false);
  assert.equal(sameData(null, {}), false);
});

test("base64 round trip, including buffers larger than one chunk", () => {
  const bytes = Uint8Array.from({ length: 100_000 }, (_, index) => (index * 31) % 256);
  assert.deepEqual(base64ToBytes(bytesToBase64(bytes)), bytes);
  assert.equal(bytesToBase64(new Uint8Array()), "");
});

test("a text style survives copy and paste", () => {
  const source = {
    fontRawName: "ABCDEF+Liberation-Sans",
    fontDisplayName: "Liberation Sans",
    fontFamily: "Arial",
    fontSize: 21.6,
    fontWeight: 700,
    fontStyle: "italic",
    color: "#AA0000",
    align: "right",
    textScaleX: 0.97,
    letterSpacing: 0.05,
    textOpacity: 0.8,
    fontAscent: 0.91,
    fontDescent: 0.21,
    baselineOffset: 19.44,
  };
  const descriptor = textStyleDescriptor(source);
  assert.ok(descriptor.startsWith(TEXT_STYLE_PREFIX));

  const target = { type: "text", text: "hello", fontSize: 16 };
  applyTextStyle(target, parseTextStyleDescriptor(descriptor), { "ABCDEF+Liberation-Sans": "g_d0_f1" });
  assert.equal(target.fontSize, 21.6);
  assert.equal(target.fontWeight, 700);
  assert.equal(target.fontStyle, "italic");
  assert.equal(target.color, "#aa0000");
  assert.equal(target.align, "right");
  assert.equal(target.fontCssFamily, "g_d0_f1");
  assert.equal(target.usesEmbeddedFont, true);
  assert.equal(target.matchedTextStyle, true);
  assert.ok(Math.abs(target.baselineOffset - 19.44) < 0.01);
  // Letter spacing travels with the horizontal scale it is part of.
  assert.equal(target.textScaleX, 0.97);
  assert.equal(target.letterSpacing, 0.05);
  const unspaced = { type: "text", text: "x", fontSize: 16, letterSpacing: 0.3 };
  applyTextStyle(unspaced, parseTextStyleDescriptor(textStyleDescriptor({ ...source, letterSpacing: undefined })), {});
  assert.equal(unspaced.letterSpacing, undefined);
});

test("pasted text styles are validated and clamped", () => {
  assert.throws(() => parseTextStyleDescriptor("not a style"));
  assert.throws(() => parseTextStyleDescriptor(`${TEXT_STYLE_PREFIX}{"v":2,"font":"X","color":"#000000"}`));
  assert.throws(() => parseTextStyleDescriptor(`${TEXT_STYLE_PREFIX}{"v":1,"font":"X","color":"red"}`));
  const style = parseTextStyleDescriptor(
    `${TEXT_STYLE_PREFIX}{"v":1,"font":"X","color":"#000000","size":1e9,"align":"justify","slant":"wavy"}`,
  );
  assert.equal(style.size, FONT_SIZE_MAX);
  assert.equal(style.align, "left");
  assert.equal(style.slant, "normal");
});

test("valid project objects pass through unchanged", () => {
  const text = { id: "t1", type: "text", page: 0, x: 1, y: 2, w: 30, h: 10, text: "hi", fontSize: 16, color: "#112233" };
  assert.deepEqual(sanitizeProjectObject(text, 1), text);
  const table = { id: "tb", type: "table", page: 0, x: 0, y: 0, w: 90, h: 40, cells: [["a", "b"], ["c", "d"]] };
  assert.deepEqual(sanitizeProjectObject(table, 1), table);
});

test("project objects with unknown types, pages, or missing fields are dropped", () => {
  const base = { type: "text", page: 0, x: 0, y: 0, w: 10, h: 10, text: "x", fontSize: 12 };
  assert.equal(sanitizeProjectObject({ ...base, type: "script" }, 1), null);
  assert.equal(sanitizeProjectObject({ ...base, page: 3 }, 1), null);
  assert.equal(sanitizeProjectObject({ ...base, page: "0" }, 1), null);
  assert.equal(sanitizeProjectObject({ ...base, w: 0 }, 1), null);
  assert.equal(sanitizeProjectObject({ ...base, x: "1" }, 1), null);
  assert.equal(sanitizeProjectObject({ ...base, fontSize: undefined }, 1), null);
  assert.equal(sanitizeProjectObject({ type: "image", page: 0, x: 0, y: 0, w: 10, h: 10 }, 1), null);
  assert.equal(sanitizeProjectObject(null, 1), null);
});

test("unsafe project values are stripped", () => {
  const object = sanitizeProjectObject({
    id: 'x" onclick="alert(1)',
    type: "text",
    page: 0,
    x: 0,
    y: 0,
    w: 10,
    h: 10,
    text: "<img onerror=alert(1)>",
    fontSize: 12,
    color: "red;background:url(javascript:alert(1))",
    align: "justify",
    onclick: "alert(1)",
    __proto__: { polluted: true },
  }, 1);
  assert.match(object.id, /^[\w-]+$/);
  assert.equal(object.color, undefined);
  assert.equal(object.align, undefined);
  assert.equal(object.onclick, undefined);
  assert.equal(object.polluted, undefined);
  // Text is kept verbatim; it is only ever rendered as text.
  assert.equal(object.text, "<img onerror=alert(1)>");

  const image = { type: "image", page: 0, x: 0, y: 0, w: 10, h: 10 };
  assert.equal(sanitizeProjectObject({ ...image, src: "javascript:alert(1)" }, 1), null);
  assert.equal(sanitizeProjectObject({ ...image, src: "https://example.com/tracker.png" }, 1), null);
  assert.equal(sanitizeProjectObject({ ...image, src: "data:image/svg+xml;base64,PHN2Zz4=" }, 1), null);
  assert.equal(sanitizeProjectObject({ ...image, src: `${PNG}");background:url("x` }, 1), null);
  assert.equal(sanitizeProjectObject({ ...image, src: PNG }, 1).src, PNG);
});

test("table cells are normalised to a rectangle of strings", () => {
  const table = sanitizeProjectObject({
    type: "table", page: 0, x: 0, y: 0, w: 90, h: 40, cells: [["a", 2], ["only one"], "not a row"],
  }, 1);
  assert.deepEqual(table.cells, [["a", "2"], ["only one", ""], ["", ""]]);
});

test("duplicate ids are replaced and non-arrays yield no objects", () => {
  const object = { id: "same", type: "whiteout", page: 0, x: 0, y: 0, w: 10, h: 10 };
  const [first, second] = sanitizeProjectObjects([object, { ...object }], 1);
  assert.equal(first.id, "same");
  assert.notEqual(second.id, "same");
  assert.deepEqual(sanitizeProjectObjects({ length: 1 }, 1), []);
});

test("removing a table row moves the paragraphs below it, lines included", () => {
  const cell = (id, text, x, y) => ({
    id, type: "pdfText", page: 0, text, x, y, w: 120, h: 12, sourceX: x, sourceY: y, sourceW: 120, sourceH: 12,
  });
  const paragraph = {
    ...cell("note", "A note in two lines", 40, 160),
    h: 26,
    sourceH: 26,
    paragraphLines: [
      { text: "A note in", x: 40, y: 160, w: 60, h: 12, baseline: 170 },
      { text: "two lines", x: 40, y: 174, w: 60, h: 12, baseline: 184 },
    ],
  };
  state.pages = [{ width: 600, height: 800 }];
  state.objects = [
    cell("a1", "One", 40, 100), cell("b1", "1", 300, 100),
    cell("a2", "Two", 40, 120), cell("b2", "2", 300, 120),
    cell("a3", "Three", 40, 140), cell("b3", "3", 300, 140),
    paragraph, cell("b4", "4", 300, 167),
  ];
  try {
    assert.equal(collapseDetectedRow(state.objects[0]), true);
    const moved = state.objects.find((object) => object.id === "note");
    assert.equal(moved.y, 140);
    assert.equal(moved.sourceY, 140);
    assert.deepEqual(moved.paragraphLines.map((line) => [line.y, line.baseline]), [[140, 150], [154, 164]]);
    assert.equal(moved.modified, undefined);
  } finally {
    state.pages = [];
    state.objects = [];
  }
});

test("gaps between words survive a project, malformed ones do not", () => {
  const line = { text: "a b c", x: 1, y: 1, w: 5, h: 10 };
  const object = (spaceGaps) => sanitizeProjectObject({
    id: "gaps",
    type: "pdfText",
    page: 0,
    x: 1,
    y: 1,
    w: 10,
    h: 10,
    text: "a b c",
    fontSize: 12,
    spaceGaps,
    paragraphLines: [{ ...line, spaceGaps }],
  }, 1);
  const kept = object([0.5, null]);
  assert.deepEqual(kept.spaceGaps, [0.5, null]);
  assert.deepEqual(kept.paragraphLines[0].spaceGaps, [0.5, null]);
  for (const malformed of [[null, null], ["x"], "0.5", [Infinity]]) {
    const dropped = object(malformed);
    assert.equal(dropped.spaceGaps, undefined);
    assert.equal(dropped.paragraphLines[0].spaceGaps, undefined);
  }
});
