import assert from "node:assert/strict";
import { test } from "node:test";

import {
  clamp,
  collectVisibleTextObjects,
  groupTextObjectsIntoParagraphs,
  isCoveredByLaterOpaqueObject,
  isMultilineTextObject,
  layoutWrappedText,
  normalizedFontKey,
  overlapWidth,
  rectangleOverlap,
  sourceBounds,
  wrapTextLines,
} from "../lib/pdf-edit-core.js";
import { restoreEditMapObjects } from "../src/pdf/edit-map.js";

/** A monospace "font": every character is 10 units wide. */
const measure = (text) => text.length * 10;

const textRun = (text, y, overrides = {}) => ({
  type: "pdfText",
  page: 0,
  x: 50,
  y,
  w: measure(text),
  h: 14,
  text,
  fontSize: 12,
  fontFamily: "Helvetica",
  fontWeight: 400,
  color: "#000000",
  baselineOffset: 11,
  ...overrides,
});

test("geometry helpers", () => {
  assert.equal(clamp(5, 0, 3), 3);
  assert.equal(clamp(-1, 0, 3), 0);
  assert.equal(overlapWidth(0, 10, 5, 20), 5);
  assert.equal(overlapWidth(0, 10, 10, 20), 0);
  assert.equal(rectangleOverlap({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 10, h: 10 }), 25);
  assert.equal(rectangleOverlap({ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: 0, w: 5, h: 5 }), 0);
  assert.deepEqual(sourceBounds({ x: 1, y: 2, w: 3, h: 4 }), { x: 1, y: 2, w: 3, h: 4 });
  assert.deepEqual(
    sourceBounds({ x: 1, y: 2, w: 3, h: 4, sourceX: 9, sourceY: 8, sourceW: 7, sourceH: 6 }),
    { x: 9, y: 8, w: 7, h: 6 },
  );
});

test("font keys ignore subset prefixes and punctuation", () => {
  assert.equal(normalizedFontKey("ABCDEF+Liberation-Sans"), normalizedFontKey("LiberationSans"));
});

test("wrapTextLines wraps on words and keeps explicit breaks", () => {
  assert.deepEqual(wrapTextLines("aaa bbb ccc", 70, measure), ["aaa bbb", "ccc"]);
  assert.deepEqual(wrapTextLines("aaa\n\nbbb", 70, measure), ["aaa", "", "bbb"]);
});

test("wrapTextLines splits a word only when it cannot fit on a line", () => {
  assert.deepEqual(wrapTextLines("abcdefghij", 40, measure), ["abcd", "efgh", "ij"]);
  assert.deepEqual(wrapTextLines("ab abcdefgh", 40, measure), ["ab", "abcd", "efgh"]);
});

test("isMultilineTextObject", () => {
  assert.equal(isMultilineTextObject({ text: "one line" }), false);
  assert.equal(isMultilineTextObject({ text: "two\nlines" }), true);
  assert.equal(isMultilineTextObject({ text: "x", multiline: true }), true);
  assert.equal(isMultilineTextObject(null), false);
});

test("adjacent prose lines are merged into one paragraph", () => {
  const lines = [
    textRun("This is the first line of a paragraph", 100),
    textRun("and this is the second line of it", 114),
    textRun("Total", 300),
  ];
  const grouped = groupTextObjectsIntoParagraphs(lines);
  assert.equal(grouped.length, 2);
  const [paragraph, label] = grouped;
  assert.equal(paragraph.text, "This is the first line of a paragraph and this is the second line of it");
  assert.equal(paragraph.multiline, true);
  assert.equal(paragraph.paragraphLines.length, 2);
  assert.equal(paragraph.lineHeight, 14);
  assert.equal(paragraph.h, 28);
  assert.equal(label.text, "Total");
});

test("a paragraph is letter-spaced only when all of its lines are", () => {
  const spaced = groupTextObjectsIntoParagraphs([
    textRun("This is the first line of a paragraph", 100, { letterSpacing: 0.1 }),
    textRun("and this is the second line of it", 114, { letterSpacing: 0.1 }),
  ]);
  assert.ok(Math.abs(spaced[0].letterSpacing - 0.1) < 1e-9);
  const mixed = groupTextObjectsIntoParagraphs([
    textRun("This is the first line of a paragraph", 100, { letterSpacing: 0.1 }),
    textRun("and this is the second line of it", 114),
  ]);
  assert.equal(mixed.length, 1);
  assert.equal(mixed[0].letterSpacing, undefined);
  // Each line keeps its own spacing for as long as the paragraph is untouched.
  assert.deepEqual(mixed[0].paragraphLines.map((line) => line.letterSpacing), [0.1, undefined]);
  const opposite = groupTextObjectsIntoParagraphs([
    textRun("This is the first line of a paragraph", 100, { letterSpacing: 0.07 }),
    textRun("and this is the second line of it", 114, { letterSpacing: -0.07 }),
  ]);
  assert.equal(opposite[0].letterSpacing, undefined);
});

test("gaps left between words stay with their line of a paragraph", () => {
  const [paragraph] = groupTextObjectsIntoParagraphs([
    textRun("This is the first line of a paragraph", 100, { spaceGaps: [null, 0.9, null, null, null, null, null] }),
    textRun("and this is the second line of it", 114),
  ]);
  assert.equal(paragraph.spaceGaps, undefined);
  assert.deepEqual(paragraph.paragraphLines.map((line) => line.spaceGaps), [[null, 0.9, null, null, null, null, null], undefined]);
});

test("lines in different typography or in table rows stay separate", () => {
  const differentColor = groupTextObjectsIntoParagraphs([
    textRun("This is the first line of a paragraph", 100),
    textRun("and this is the second line of it", 114, { color: "#ff0000" }),
  ]);
  assert.equal(differentColor.length, 2);

  const tableRows = groupTextObjectsIntoParagraphs([
    textRun("A description of the first item", 100),
    textRun("$10.00", 100, { x: 500 }),
    textRun("A description of the second item", 114),
    textRun("$12.00", 114, { x: 500 }),
  ]);
  assert.equal(tableRows.length, 4);
});

test("an untouched paragraph keeps its source line breaks", () => {
  const [paragraph] = groupTextObjectsIntoParagraphs([
    textRun("This is the first line of a paragraph", 100),
    textRun("and this is the second line of it", 114),
  ]);
  // A font measuring 1% wider than the source must not reflow the paragraph.
  const wider = (text) => measure(text) * 1.01;
  assert.deepEqual(
    layoutWrappedText(paragraph, paragraph.text, paragraph.w, wider),
    ["This is the first line of a paragraph", "and this is the second line of it"],
  );
});

test("an edited or resized paragraph is re-wrapped", () => {
  const [paragraph] = groupTextObjectsIntoParagraphs([
    textRun("This is the first line of a paragraph", 100),
    textRun("and this is the second line of it", 114),
  ]);
  const edited = `${paragraph.text} now`;
  assert.deepEqual(layoutWrappedText(paragraph, edited, paragraph.w, measure), wrapTextLines(edited, paragraph.w, measure));

  const narrowed = { ...paragraph, w: 200 };
  assert.deepEqual(
    layoutWrappedText(narrowed, narrowed.text, narrowed.w, measure),
    wrapTextLines(narrowed.text, narrowed.w, measure),
  );
});

test("text hidden under a later opaque object is left out of the export", () => {
  const visible = { type: "pdfText", page: 0, x: 0, y: 0, w: 100, h: 10, text: "visible" };
  const covered = { type: "pdfText", page: 0, x: 0, y: 50, w: 100, h: 10, text: "covered" };
  const otherPage = { type: "pdfText", page: 1, x: 0, y: 50, w: 100, h: 10, text: "other page" };
  const cover = { type: "whiteout", page: 0, x: 0, y: 45, w: 100, h: 20 };
  const above = { type: "text", page: 0, x: 0, y: 50, w: 100, h: 10, text: "typed over the cover" };
  const objects = [visible, covered, otherPage, cover, above];

  assert.equal(isCoveredByLaterOpaqueObject(objects, covered), true);
  assert.equal(isCoveredByLaterOpaqueObject(objects, above), false);
  assert.deepEqual(collectVisibleTextObjects(objects).map((object) => object.text), [
    "visible",
    "other page",
    "typed over the cover",
  ]);
});

test("deleted covers and deleted or empty text do not count", () => {
  const text = { type: "pdfText", page: 0, x: 0, y: 0, w: 100, h: 10, text: "kept" };
  const removedCover = { type: "whiteout", page: 0, x: 0, y: 0, w: 100, h: 10, deleted: true };
  const deleted = { type: "pdfText", page: 0, x: 0, y: 30, w: 100, h: 10, text: "gone", deleted: true };
  const blank = { type: "text", page: 0, x: 0, y: 60, w: 100, h: 10, text: "   " };
  assert.deepEqual(collectVisibleTextObjects([text, removedCover, deleted, blank]), [text]);
});

test("a saved piece that detection reads as part of a longer run is not restored twice", () => {
  const detected = textRun("Tran Thi Hong, born 1990", 100, { x: 50, w: 240 });
  const savedPiece = (text, x, w) => ({ type: "text", page: 0, x, y: 100, w, h: 14, text, fontSize: 12 });
  const editMap = {
    version: 3,
    objects: [
      savedPiece("Tran Thi Ho", 50, 110),
      savedPiece("ng, born 1990", 160, 130),
      savedPiece("Elsewhere", 50, 140),
    ],
  };
  const restored = restoreEditMapObjects(editMap, [detected], 0, { width: 600, height: 800 });
  // The run is made of the two pieces: they come back in its place, each once.
  assert.deepEqual(restored.map((object) => object.text), ["Tran Thi Ho", "ng, born 1990", "Elsewhere"]);
  assert.ok(restored.slice(0, 2).every((object) => object.fontFamily === detected.fontFamily));

  // A run that holds more than its saved pieces stays, and the pieces are not restored again.
  const longer = textRun("Tran Thi Hong, born 1990 in Hanoi", 100, { x: 50, w: 330 });
  const kept = restoreEditMapObjects(editMap, [longer], 0, { width: 600, height: 800 });
  assert.deepEqual(kept.map((object) => object.text), ["Tran Thi Hong, born 1990 in Hanoi", "Elsewhere"]);
});

test("a run detection read without its spaces takes the saved text", () => {
  const detected = textRun("Новыйрайон,площадь", 100, { x: 50, w: 180, spaceGaps: [0.5] });
  const editMap = {
    version: 3,
    objects: [{ type: "text", page: 0, x: 50, y: 100, w: 180, h: 14, text: "Новый район, площадь", fontSize: 12 }],
  };
  const restored = restoreEditMapObjects(editMap, [detected], 0, { width: 600, height: 800 });
  assert.equal(restored.length, 1);
  assert.equal(restored[0].text, "Новый район, площадь");
  assert.equal(restored[0].spaceGaps, undefined);
});

test("saved text is found again without the invisible marks the export left out", () => {
  const page = { width: 600, height: 800 };
  const saved = (text, w) => ({ version: 3, objects: [{ type: "text", page: 0, x: 50, y: 100, w, h: 14, text, fontSize: 12 }] });
  // Drawn in a font other than the source's, the accent mark is not in the export.
  const redrawn = textRun("phô, Hà Nư", 100, { x: 50, w: 100 });
  const restored = restoreEditMapObjects(saved("phô\u034f, Hà Nư", 100), [redrawn], 0, page);
  assert.deepEqual(restored.map((object) => object.text), ["phô, Hà Nư"]);

  // A run that lost its spaces keeps its own marks and takes the saved spaces.
  const marked = textRun("phô\u034f,Hà", 100, { x: 50, w: 60 });
  const spaced = restoreEditMapObjects(saved("phô, Hà", 60), [marked], 0, page);
  assert.deepEqual(spaced.map((object) => object.text), ["phô\u034f, Hà"]);

  // A piece of a longer run, but for its marks and spaces, is not restored again.
  const longer = textRun("ông Ngô\u034f,bà Tô\u034f,cô Lê", 100, { x: 50, w: 200 });
  const kept = restoreEditMapObjects(saved("ông Ngô, bà Tô", 120), [longer], 0, page);
  assert.deepEqual(kept.map((object) => object.text), ["ông Ngô\u034f,bà Tô\u034f,cô Lê"]);
});

test("a paragraph that takes its spaces from the saved text keeps its lines", () => {
  const detected = textRun("Новыйрайон,площадь иёлка", 100, {
    x: 50,
    w: 120,
    textScaleX: 1,
    paragraphLines: [
      { text: "Новыйрайон,", x: 50, y: 100, w: 120, h: 14 },
      { text: "площадьиёлка", x: 50, y: 114, w: 110, h: 14, spaceGaps: [0.4] },
    ],
  });
  const editMap = {
    version: 3,
    objects: [{ type: "text", page: 0, x: 50, y: 100, w: 120, h: 28, text: "Новый район, площадь и ёлка", fontSize: 12, multiline: true }],
  };
  const measureText = (object, text) => text.length * 10;
  const [restored] = restoreEditMapObjects(editMap, [detected], 0, { width: 600, height: 800 }, { measureText });
  assert.equal(restored.text, "Новый район, площадь и ёлка");
  assert.deepEqual(restored.paragraphLines.map((line) => line.text), ["Новый район,", "площадь и ёлка"]);
  assert.equal(restored.paragraphLines[1].spaceGaps, undefined);
  // Measured without its spaces, the text was squeezed less than it is with them.
  assert.ok(Math.abs(restored.textScaleX - 24 / 27) < 1e-9);
});
