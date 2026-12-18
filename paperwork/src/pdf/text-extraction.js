/** Text detection: positions, fonts, colours, and ink opacity of PDF text. */

import { clamp } from "../../lib/geometry.js";
import { groupTextObjectsIntoParagraphs } from "../../lib/paragraphs.js";
import { ACCENT_MARK, isOverlaidAccent } from "../../lib/source-fonts.js";
import { drawScaledText, sourceCanvasFont, sourceTextWidth } from "../canvas-text.js";
import { FALLBACK_TEXT_COLOR, NEW_TEXT_COLOR } from "../constants.js";
import { isRotatedText } from "../object-types.js";
import { colorDistance, operatorCmyk, operatorGray, operatorRgb, rgbHex } from "../utils/color.js";
import { uid } from "../utils/id.js";
import { getFontMetadata } from "./fonts.js";
import { pdfjsLib } from "./pdfjs.js";

/** PDF text rendering modes that paint nothing (3: invisible, 7: clip only). */
const INVISIBLE_RENDERING_MODES = new Set([3, 7]);
const IDENTITY_MATRIX = [1, 0, 0, 1, 0, 0];

/** The six numbers of a PDF.js matrix argument (an array or typed array), or null. */
function matrixOf(value) {
  const matrix = Array.from({ length: 6 }, (_, index) => Number(value?.[index]));
  return matrix.every(Number.isFinite) ? matrix : null;
}

/** `matrix` applied after `ctm`: the CTM once a `cm` (or a form's matrix) is applied. */
function concatenate(matrix, ctm) {
  const [a, b, c, d, e, f] = matrix;
  const [A, B, C, D, E, F] = ctm;
  return [a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F];
}

/** Letter spacing below this fraction of the font size is taken for none. */
const MINIMUM_LETTER_SPACING = 0.01;

/**
 * Text in the form in which text items and painted glyphs are compared.
 * PDF.js spells some glyphs out in its text items (a ligature as its
 * letters) and puts spaces where the PDF only moves to the next word; both
 * sides are therefore compared in compatibility form and without whitespace.
 * Accents are left out: a PDF may paint one as a glyph of its own, which
 * the text item joins with its letter. Decomposing (not composing) keeps
 * the form of a string equal to the forms of its glyphs put together.
 */
const matchingForm = (text) => String(text).normalize("NFKD").replace(/[\s\p{M}]+/gu, "");

/**
 * Replay a page's operator list and return every painted glyph with the fill
 * colour and visibility in effect when it was shown. Colour, rendering mode,
 * font size, and character spacing are part of the graphics state, so they
 * are saved and restored with it.
 *
 * Glyphs are listed by their text in matching form (see `matchingForm`),
 * one entry per UTF-16 unit; whitespace glyphs leave no entry. The first
 * entry of each glyph carries `glyphStart` and `gap`: the extra space
 * between the glyph and the letter before it, as a fraction of the font
 * size (the character spacing plus whatever the text operator moves between
 * the two). `gap` is null where that is not known or not letter spacing: at
 * the start of a run and next to a space. `spacesBefore` counts the
 * whitespace glyphs painted between the glyph and the one before it.
 */
function collectPaintedCharacters(operatorList) {
  const OPS = pdfjsLib.OPS;
  const pushOperations = new Set([OPS.save, OPS.paintFormXObjectBegin, OPS.beginGroup]);
  const placingOperations = new Set([
    OPS.beginText, OPS.setTextMatrix, OPS.moveText, OPS.setLeadingMoveText, OPS.nextLine,
  ]);
  const popOperations = new Set([OPS.restore, OPS.paintFormXObjectEnd, OPS.endGroup]);
  const characters = [];
  const stack = [];
  let graphics = {
    fillColor: "#000000", invisible: false, fontSize: 0, characterSpacing: 0, wordSpacing: 0, horizontalScale: 1,
    ctm: IDENTITY_MATRIX,
  };
  // Spaces can be painted by a text operator of their own, so this runs across operators.
  let spacesBefore = 0;
  // Text-space advance PDF.js left out of its text positions since the text was last placed.
  let unplaced = 0;
  // Counts the operators that place text: PDF.js catches up on its lag at each.
  let placement = 0;
  // Where glyphs are painted, as PDF.js renders them: the text line matrix, the
  // pen's distance along it (text space), and the leading for the next line.
  // Points are in the page's default space: PDF.js can make one text item of
  // text objects that each placed their text with a `cm` of their own.
  let textState = { lineMatrix: IDENTITY_MATRIX, pen: 0, leading: 0 };
  const penPoint = () => {
    if (!Number.isFinite(textState.pen)) return null;
    const [a, b, , , e, f] = textState.lineMatrix;
    const [x, y] = [e + a * textState.pen, f + b * textState.pen];
    const [A, B, C, D, E, F] = graphics.ctm;
    return [A * x + C * y + E, B * x + D * y + F];
  };
  const moveLine = (tx, ty) => {
    const [a, b, c, d, e, f] = textState.lineMatrix;
    textState = { ...textState, lineMatrix: [a, b, c, d, e + tx * a + ty * c, f + tx * b + ty * d], pen: 0 };
  };

  for (let index = 0; index < operatorList.fnArray.length; index += 1) {
    const operation = operatorList.fnArray[index];
    const args = operatorList.argsArray[index];
    if (pushOperations.has(operation)) {
      // PDF.js keeps its text position with the rest of the state.
      stack.push({ ...graphics, unplaced, textState: { ...textState } });
      if (operation === OPS.paintFormXObjectBegin) {
        const formMatrix = matrixOf(args?.[0]);
        if (formMatrix) graphics.ctm = concatenate(formMatrix, graphics.ctm);
      }
    } else if (operation === OPS.transform) {
      const matrix = matrixOf(args);
      if (matrix) graphics.ctm = concatenate(matrix, graphics.ctm);
    } else if (popOperations.has(operation)) {
      const saved = stack.pop();
      if (saved) ({ unplaced, textState, ...graphics } = saved);
    } else if (operation === OPS.setFillRGBColor) {
      graphics.fillColor = operatorRgb(args) || graphics.fillColor;
    } else if (operation === OPS.setFillGray) {
      graphics.fillColor = operatorGray(args) || graphics.fillColor;
    } else if (operation === OPS.setFillCMYKColor) {
      graphics.fillColor = operatorCmyk(args) || graphics.fillColor;
    } else if (operation === OPS.setTextRenderingMode) {
      graphics.invisible = INVISIBLE_RENDERING_MODES.has(args?.[0]);
    } else if (operation === OPS.setFont) {
      graphics.fontSize = Math.abs(Number(args?.[1])) || 0;
    } else if (operation === OPS.setCharSpacing) {
      graphics.characterSpacing = Number(args?.[0]) || 0;
    } else if (operation === OPS.setHScale) {
      graphics.horizontalScale = Number.isFinite(Number(args?.[0])) ? Number(args[0]) / 100 : 1;
    } else if (operation === OPS.setLeading) {
      textState = { ...textState, leading: Number(args?.[0]) || 0 };
    } else if (placingOperations.has(operation)) {
      unplaced = 0;
      placement += 1;
      if (operation === OPS.beginText) {
        textState = { ...textState, lineMatrix: IDENTITY_MATRIX, pen: 0 };
      } else if (operation === OPS.setTextMatrix) {
        const matrix = matrixOf(args?.[0]?.length === 6 ? args[0] : args);
        textState = { ...textState, lineMatrix: matrix || IDENTITY_MATRIX, pen: 0 };
      } else if (operation === OPS.nextLine) {
        moveLine(0, -textState.leading);
      } else {
        const [tx, ty] = [Number(args?.[0]) || 0, Number(args?.[1]) || 0];
        if (operation === OPS.setLeadingMoveText) textState = { ...textState, leading: -ty };
        moveLine(tx, ty);
      }
    } else if (operation === OPS.setWordSpacing) {
      graphics.wordSpacing = Number(args?.[0]) || 0;
    } else if (operation === OPS.showText) {
      const spacing = graphics.fontSize > 0 ? graphics.characterSpacing / graphics.fontSize : 0;
      const wordSpacing = graphics.fontSize > 0 ? graphics.wordSpacing / graphics.fontSize : 0;
      let previousWasLetter = false;
      let hadGlyph = false;
      let moved = 0;
      // From the last letter on: the distance covered so far (ems), whether
      // spaces were painted, and whether the PDF moved the text in between.
      let run = null;
      const scale = graphics.horizontalScale;
      for (const glyph of args?.[0] || []) {
        if (typeof glyph === "number") {
          // A number moves the following text back by that many thousandths of the font size.
          moved -= glyph / 1000;
          textState.pen -= glyph / 1000 * graphics.fontSize * scale;
          if (run) {
            run.width -= glyph / 1000;
            run.moved = true;
          }
          continue;
        }
        const unicode = glyph?.unicode || "";
        const start = penPoint();
        textState.pen += ((Number(glyph?.width) / 1000) * graphics.fontSize + graphics.characterSpacing
          + (glyph?.isSpace ? graphics.wordSpacing : 0)) * scale;
        const end = penPoint();
        // PDF.js marks every glyph of character code 32 as a space, but a
        // subset font can give that code to a letter: the text decides.
        const isLetter = Boolean(unicode.trim());
        const units = matchingForm(unicode).split("");
        if (!units.length && unicode.trim()) {
          // An accent painted on its own: part of the letter before it. Its
          // paint is kept with that letter, for a text item of the accent alone.
          const owner = characters.at(-1);
          if (owner) (owner.accents ??= []).push({ color: graphics.fillColor, invisible: graphics.invisible });
          moved = 0;
          if (run) run = { width: spacing, spaces: 0, moved: false };
          continue;
        }
        const gap = previousWasLetter && isLetter ? spacing + moved : null;
        // A space the PDF painted and then moved the text past (a gap left
        // for something painted elsewhere): the whole gap between the words.
        const wordGap = isLetter && run?.spaces && run.moved && run.width >= MINIMUM_REDRAWN_GAP ? run.width : null;
        const unplacedWidth = takenForDiacritic(unicode) ? (Number(glyph?.width) / 1000 || 0) * graphics.fontSize : 0;
        const overlay = hadGlyph && isOverlaidAccent(glyph, -moved * 1000);
        units.forEach((character, unit) => {
          characters.push({
            character,
            color: graphics.fillColor,
            invisible: graphics.invisible,
            start,
            end,
            ...(unit === 0
              ? {
                glyphStart: true,
                gap,
                spacesBefore,
                wordGap,
                // The distance from the letter before (ems), spaces included, where known.
                distance: isLetter && run ? run.width : null,
                unplacedBefore: unplaced,
                unplacedWidth,
                placement,
                ...(overlay ? { overlay } : {}),
                fontSize: graphics.fontSize,
              }
              : { gap: null }),
          });
        });
        unplaced += unplacedWidth;
        if (isLetter) {
          run = { width: spacing, spaces: 0, moved: false };
        } else if (run) {
          const advance = Number(glyph?.width) / 1000;
          if (Number.isFinite(advance)) {
            run.width += advance + spacing + (glyph?.isSpace ? wordSpacing : 0);
            run.spaces += 1;
          } else {
            run = null;
          }
        }
        if (units.length) spacesBefore = 0;
        else if (!isLetter && (glyph?.isSpace || unicode)) spacesBefore += 1;
        previousWasLetter = isLetter;
        hadGlyph = true;
        moved = 0;
      }
    }
  }
  return characters;
}

/** The gap between letters (ems) from which PDF.js puts a space between them. */
const PDFJS_SPACE_GAP = 0.102;
/**
 * The narrowest gap after a painted space (ems) that is redrawn as a gap of
 * its own rather than as a space: it is drawn without the space glyph, so it
 * has to be wide enough, with room to spare, for a reader to see a space in
 * it. (A gap PDF.js put a space into had no space glyph in the source either.)
 */
const MINIMUM_REDRAWN_GAP = 0.15;

/**
 * Whether PDF.js takes a glyph for a zero-width diacritic in its text
 * content: it does so for any glyph whose text holds a combining mark, even
 * a whole letter written decomposed ("o" + U+0323 + U+0302). Such a letter is
 * still painted at its full width, so text positions and widths PDF.js
 * reports leave its advance out.
 */
const takenForDiacritic = (unicode) => !/^\s/u.test(unicode) && /\p{Mn}/u.test(unicode);

/**
 * The letter spacing of a run of painted characters, as a fraction of the
 * font size, or 0. It takes most pairs of letters to agree: kerning moves a
 * few pairs, letter spacing moves nearly all of them by the same amount.
 * The gap before the first character (to the text before the run) and the
 * gaps at `skippedGaps` (where the PDF moved over something it did not paint
 * here, such as letters painted in another font) say nothing about it.
 */
function letterSpacingOf(painted, skippedGaps) {
  const letters = painted.filter(({ glyphStart }) => glyphStart).length;
  const gaps = painted
    .filter((character, index) => index > 0 && !skippedGaps.has(index))
    .map(({ gap }) => gap)
    .filter(Number.isFinite)
    .sort((first, second) => first - second);
  if (gaps.length < 3 || gaps.length < letters / 2) return 0;
  const median = gaps[Math.floor(gaps.length / 2)];
  return Math.abs(median) >= MINIMUM_LETTER_SPACING ? median : 0;
}

/**
 * The spaces PDF.js put into `text` (an item's text, matched to the glyphs
 * `painted`) where the PDF painted none: gaps it took for spaces between
 * words. Returns `positions`, the places in `painted` before which such a
 * space stands, and `gaps`, one entry per run of whitespace in the trimmed
 * text: the width of the gap in ems where it was inserted and is known, or
 * where the PDF painted a space and moved the text on past it; otherwise null.
 */
function insertedSpaces(text, painted) {
  const positions = new Set();
  const gaps = [];
  let position = 0;
  let afterSpace = false;
  for (const character of text.trim()) {
    if (/\s/u.test(character)) {
      afterSpace = true;
      continue;
    }
    const length = matchingForm(character).length;
    if (!length) continue;
    if (afterSpace) {
      const inserted = position > 0 && !(painted[position]?.spacesBefore > 0);
      if (inserted) positions.add(position);
      const gap = inserted ? painted[position]?.gap : painted[position]?.wordGap;
      gaps.push(Number.isFinite(gap) ? gap : null);
    }
    afterSpace = false;
    position += length;
  }
  return { positions, gaps };
}

/**
 * `text` with the spaces PDF.js left out. It drops a painted space when the
 * text after it is pulled back over it (tightly condensed text), and it puts
 * in no space before a glyph it takes for a diacritic (see
 * `takenForDiacritic`), even where that is a whole letter as far from the one
 * before as letters it does part with a space. A space goes back in both
 * cases. After such a glyph, on the other hand, PDF.js can put in a space
 * between two letters that touch: that one goes.
 */
function withSkippedSpaces(text, painted) {
  let result = "";
  let position = 0;
  let pending = "";
  let before = null;
  for (const character of text) {
    if (/\s/u.test(character)) {
      pending += character;
      continue;
    }
    const length = matchingForm(character).length;
    const glyph = painted[position];
    if (length && position > 0) {
      const spaceWasPainted = glyph?.spacesBefore > 0;
      const spaceWasSkipped = glyph?.unplacedWidth > 0 && glyph.gap >= PDFJS_SPACE_GAP;
      // After such a glyph PDF.js measures from the letter before it, and
      // puts in a space for a gap it has already counted.
      const spaceIsSpurious = before?.unplacedWidth > 0 && !spaceWasPainted
        && Number.isFinite(glyph?.gap) && glyph.gap < PDFJS_SPACE_GAP;
      if (pending && spaceIsSpurious) pending = "";
      else if (!pending && (spaceWasPainted || spaceWasSkipped)) pending = " ";
    }
    result += pending + character;
    pending = "";
    if (length) before = glyph;
    position += length;
  }
  return result + pending;
}

/**
 * Where the paint changes within an item's text (`text`, matched to the
 * glyphs `painted`): `[{ from, to, color, invisible }]` in string offsets,
 * spaces at the edges left out; null when the whole item is painted alike.
 * PDF.js keeps differently painted text apart only where the PDF marks it
 * up as content of its own, which untagged PDFs do not.
 */
function paintRunsOf(text, painted) {
  const runs = [];
  let position = 0;
  let offset = 0;
  for (const character of text) {
    const length = /\s/u.test(character) ? 0 : matchingForm(character).length;
    const glyph = length ? painted[position] : null;
    if (glyph) {
      const last = runs.at(-1);
      if (last && last.color === glyph.color && last.invisible === glyph.invisible) {
        last.to = offset + character.length;
        last.end = glyph.end;
      } else {
        runs.push({
          from: offset, to: offset + character.length, color: glyph.color, invisible: glyph.invisible,
          start: glyph.start, end: glyph.end,
        });
      }
    } else if (runs.length) {
      // Characters without a glyph of their own (marks) go with the run they follow.
      if (!/\s/u.test(character)) runs.at(-1).to = offset + character.length;
    }
    offset += character.length;
    position += length;
  }
  return runs.length > 1 ? placedRuns(runs, painted) : null;
}

/** How far (a fraction of the item) a run's position may stray off its item or into the run before it. */
const PLACEMENT_TOLERANCE = 0.05;

/**
 * `runs` with where each starts (`offset`) and how long it is (`share`), as
 * fractions of the length of the item's painted glyphs, where the positions
 * of all glyphs are known.
 */
function placedRuns(runs, painted) {
  const first = painted.find((character) => character.start)?.start;
  const last = painted.findLast((character) => character.end)?.end;
  const known = first && last && painted.every((character) => character.start && character.end);
  const direction = known ? [last[0] - first[0], last[1] - first[1]] : null;
  const length = direction ? direction[0] ** 2 + direction[1] ** 2 : 0;
  const along = (point) => ((point[0] - first[0]) * direction[0] + (point[1] - first[1]) * direction[1]) / length;
  const placed = length > 0 ? runs.map(({ start, end }) => [along(start), along(end)]) : [];
  // Runs out of order or off the item mean the positions are not to be
  // trusted (a matrix this misses): their natural widths place them instead.
  const trusted = placed.length && placed.every(([from, to], index) => (
    Number.isFinite(from) && to > from && from >= -PLACEMENT_TOLERANCE && to <= 1 + PLACEMENT_TOLERANCE
    && (index === 0 || from >= placed[index - 1][1] - PLACEMENT_TOLERANCE)
  ));
  return runs.map((run, index) => {
    const result = { ...run };
    delete result.start;
    delete result.end;
    return trusted ? { ...result, offset: placed[index][0], share: placed[index][1] - placed[index][0] } : result;
  });
}

/**
 * `text` with `ACCENT_MARK` before every glyph painted as an accent over the
 * glyph before it (see `isOverlaidAccent`). The text PDF.js gives such an
 * accent can be a comma or an apostrophe; the mark tells it from the real one,
 * so that the PDF's own glyphs redraw each the way it was drawn.
 */
function withAccentMarks(text, painted) {
  let result = "";
  let position = 0;
  for (const character of text) {
    const length = /\s/u.test(character) ? 0 : matchingForm(character).length;
    if (length && painted[position]?.overlay) result += ACCENT_MARK;
    result += character;
    position += length;
  }
  return result;
}

/** The paint of an item that is an accent alone, from the letter painted before it. */
function accentStyle(characters, cursor) {
  const owner = characters[cursor - 1];
  if (!owner) return null;
  const { color, invisible } = owner.accents?.shift() || owner;
  return { color, invisible, letterSpacing: 0 };
}

/**
 * Find how each text item was painted by matching the item strings against
 * the page's glyph stream. Returns one `{ color, invisible, letterSpacing }`
 * per item, or null where the item could not be located.
 *
 * Items come in the order their text is painted. An item that cannot be
 * found is assumed to take up about as many glyphs as it has characters, and
 * those are skipped: otherwise the next item could be found among them and
 * take on the colour, visibility, or spacing of different text.
 */
async function getTextPaintStyles(page, items) {
  const characters = collectPaintedCharacters(await page.getOperatorList());
  const stream = characters.map(({ character }) => character).join("");
  const styles = Array(items.length).fill(null);
  let cursor = 0;
  let skipped = 0;
  items.forEach((item, itemIndex) => {
    const text = matchingForm(item.str || "");
    if (!text) {
      // After an item that was not found, the letter before is not known.
      if (String(item.str || "").trim() && !skipped) styles[itemIndex] = accentStyle(characters, cursor);
      return;
    }
    const start = stream.indexOf(text, cursor + skipped);
    if (start < 0) {
      skipped += text.length;
      return;
    }
    skipped = 0;
    const painted = characters.slice(start, start + text.length);
    // Where the gaps between letters are so wide that PDF.js put in a space
    // between most of them, those spaces already stand for the letter
    // spacing; it must not be applied on top of them. A space here and there
    // only stands for a gap between words the PDF did not paint as a space.
    const itemText = withAccentMarks(withSkippedSpaces(String(item.str), painted), painted);
    const inserted = insertedSpaces(itemText, painted);
    const letters = painted.filter(({ glyphStart }) => glyphStart).length;
    const spacingIsInText = inserted.positions.size >= Math.max(2, letters / 2);
    const counts = new Map();
    for (const { color } of painted) counts.set(color, (counts.get(color) || 0) + 1);
    // The advance of letters PDF.js read as zero-width diacritics, in text
    // space at the item's font size: before the item, then within it.
    const unplacedBefore = painted[0]?.unplacedBefore || 0;
    // Where the item goes on past an operator that places text, the gap PDF.js
    // measures there already makes up for the advance it left out before.
    const lastPlacement = painted.findLast((character) => character.glyphStart)?.placement;
    let unplacedWidth = painted
      .filter((character) => character.placement === lastPlacement)
      .reduce((sum, character) => sum + (character.unplacedWidth || 0), 0);
    // Such letters at the end of the item lose the gap before them as well
    // (spaces included): PDF.js only counts a gap when it reaches the next
    // letter it places.
    for (let index = painted.length - 1; index > 0; index -= 1) {
      const character = painted[index];
      if (!character.glyphStart) continue;
      if (!(character.unplacedWidth > 0)) break;
      unplacedWidth += (Number.isFinite(character.distance) ? character.distance : 0) * character.fontSize;
    }
    styles[itemIndex] = {
      ...(unplacedBefore || unplacedWidth
        ? { unplaced: { before: unplacedBefore, width: unplacedWidth, fontSize: painted[0].fontSize } }
        : {}),
      color: [...counts.entries()].sort((first, second) => second[1] - first[1])[0]?.[0] || null,
      invisible: painted.every((character) => character.invisible),
      letterSpacing: spacingIsInText ? 0 : letterSpacingOf(painted, inserted.positions),
      ...(inserted.gaps.some(Number.isFinite) ? { spaceGaps: inserted.gaps } : {}),
      ...(itemText !== item.str ? { text: itemText } : {}),
      spaceBefore: painted[0]?.spacesBefore > 0,
      paintRuns: paintRunsOf(itemText, painted),
    };
    cursor = start + text.length;
  });
  return styles;
}

/**
 * Estimate a text colour from rendered pixels: take the most common edge
 * colour as background and average the pixels furthest from it.
 */
function sampleTextColor(canvas, x, y, width, height, fallback = NEW_TEXT_COLOR) {
  const scaleX = canvas.width / Number.parseFloat(canvas.style.width || canvas.width);
  const scaleY = canvas.height / Number.parseFloat(canvas.style.height || canvas.height);
  const left = clamp(Math.floor(x * scaleX), 0, canvas.width - 1);
  const top = clamp(Math.floor(y * scaleY), 0, canvas.height - 1);
  const sampleWidth = clamp(Math.ceil(width * scaleX), 1, canvas.width - left);
  const sampleHeight = clamp(Math.ceil(height * scaleY), 1, canvas.height - top);
  const pixels = canvas.getContext("2d").getImageData(left, top, sampleWidth, sampleHeight).data;
  const edgeHistogram = new Map();
  const colors = [];

  for (let row = 0; row < sampleHeight; row += 1) {
    for (let column = 0; column < sampleWidth; column += 1) {
      const index = (row * sampleWidth + column) * 4;
      if (pixels[index + 3] < 160) continue;
      const color = [pixels[index], pixels[index + 1], pixels[index + 2]];
      colors.push(color);
      if (row === 0 || column === 0 || row === sampleHeight - 1 || column === sampleWidth - 1) {
        const key = color.map((value) => Math.round(value / 8) * 8).join(",");
        edgeHistogram.set(key, (edgeHistogram.get(key) || 0) + 1);
      }
    }
  }
  if (!colors.length) return fallback;
  const backgroundKey = [...edgeHistogram.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "255,255,255";
  const background = backgroundKey.split(",").map(Number);
  const candidates = colors
    .map((color) => ({ color, distance: colorDistance(color, background) }))
    .filter((sample) => sample.distance > 24);
  if (!candidates.length) return fallback;
  const maximum = Math.max(...candidates.map((sample) => sample.distance));
  const core = candidates.filter((sample) => sample.distance >= maximum * 0.96);
  const average = [0, 1, 2].map((channel) => core.reduce((sum, sample) => sum + sample.color[channel], 0) / core.length);
  return rgbHex(...average);
}

function imageInkStrength(data) {
  let strength = 0;
  for (let index = 0; index < data.length; index += 4) {
    if (data[index + 3] < 160) continue;
    const luminance = data[index] * 0.2126 + data[index + 1] * 0.7152 + data[index + 2] * 0.0722;
    const darkness = 255 - luminance;
    if (darkness > 2) strength += darkness;
  }
  return strength;
}

function regionInkStrength(canvas, x, y, width, height) {
  const left = clamp(Math.floor(x), 0, canvas.width - 1);
  const top = clamp(Math.floor(y), 0, canvas.height - 1);
  const sampleWidth = clamp(Math.ceil(width), 1, canvas.width - left);
  const sampleHeight = clamp(Math.ceil(height), 1, canvas.height - top);
  const data = canvas.getContext("2d").getImageData(left, top, sampleWidth, sampleHeight).data;
  return imageInkStrength(data);
}

/**
 * Compare the ink in the source rendering with our own canvas rendering of
 * the same text to estimate how opaque the original glyphs were painted.
 */
function calibrateTextOpacity(sourceCanvas, object) {
  const width = Math.max(1, Math.ceil(object.w));
  const height = Math.max(1, Math.ceil(object.h));
  const rendered = document.createElement("canvas");
  rendered.width = width;
  rendered.height = height;
  const context = rendered.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.fillStyle = object.color || FALLBACK_TEXT_COLOR;
  context.font = sourceCanvasFont(object, object.fontSize);
  context.textBaseline = "alphabetic";
  drawScaledText(context, object, object.text, 0, object.baselineOffset || object.fontSize * 0.9);

  const sourceInk = regionInkStrength(sourceCanvas, object.x, object.y, object.w, object.h);
  const renderedInk = imageInkStrength(context.getImageData(0, 0, width, height).data);
  if (sourceInk <= 0 || renderedInk <= 0) return 1;
  return clamp(sourceInk / renderedInk, 0.35, 1);
}

/**
 * Detect the page's text runs and return them as `pdfText` objects, with
 * adjacent prose lines merged into paragraphs. CSS families PDF.js registered
 * for embedded fonts are recorded in `fontFaces`.
 */
export async function extractPageText(page, viewport, pageIndex, canvas, fontFaces) {
  const content = await page.getTextContent();
  const paintStyles = await getTextPaintStyles(page, content.items);
  const extracted = [];
  for (let itemIndex = 0; itemIndex < content.items.length; itemIndex += 1) {
    const item = content.items[itemIndex];
    if (!item.str?.trim()) continue;
    const text = paintStyles[itemIndex]?.text ?? item.str;
    const transform = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const unplaced = paintStyles[itemIndex]?.unplaced;
    if (unplaced?.fontSize > 0) {
      // Put back the advance of letters PDF.js took for zero-width diacritics.
      const shift = unplaced.before / unplaced.fontSize;
      transform[4] += transform[0] * shift;
      transform[5] += transform[1] * shift;
    }
    const fontSize = Math.max(6, Math.hypot(transform[2], transform[3]));
    const style = content.styles[item.fontName] || {};
    const ascent = Number.isFinite(style.ascent) ? style.ascent : 0.9;
    const descent = Number.isFinite(style.descent) ? Math.abs(style.descent) : 0.2;
    const x = transform[4];
    const y = transform[5] - fontSize * ascent;
    const unplacedWidth = unplaced?.fontSize > 0
      ? Math.hypot(transform[0], transform[1]) * unplaced.width / unplaced.fontSize
      : 0;
    const measuredWidth = item.width * viewport.scale + unplacedWidth;
    const width = Math.max(4, measuredWidth);
    const height = Math.max(fontSize * (ascent + descent), 8);
    const font = getFontMetadata(page, item, style, fontFaces);
    const color = paintStyles[itemIndex]?.color || sampleTextColor(canvas, x, y, width, height, FALLBACK_TEXT_COLOR);
    const naturalWidth = sourceTextWidth({ ...font, fontSize }, text);
    // A run narrower than the smallest box (an accent placed on its own) has no width to compare.
    const textScaleX = naturalWidth > 0 && measuredWidth >= width ? clamp(width / naturalWidth, 0.5, 2) : 1;

    const object = {
      id: uid(),
      type: "pdfText",
      page: pageIndex,
      x,
      y,
      w: width,
      h: height,
      text,
      fontSize,
      color,
      ...font,
      baselineOffset: fontSize * ascent,
      fontAscent: ascent,
      fontDescent: descent,
      textScaleX,
      textRotation: Math.atan2(transform[1], transform[0]) * 180 / Math.PI,
      align: "left",
      modified: false,
      sourceX: x,
      sourceY: y,
      sourceW: width,
      sourceH: height,
    };
    // Text painted invisibly (typically an OCR layer over a scan) stays invisible unless edited.
    if (paintStyles[itemIndex]?.invisible) object.invisible = true;
    // Letter spacing is kept for the export; the editor shows it as wider letters (`textScaleX`).
    if (paintStyles[itemIndex]?.letterSpacing) object.letterSpacing = paintStyles[itemIndex].letterSpacing;
    // Gaps between words the PDF left without painting a space, to be repeated on export.
    if (paintStyles[itemIndex]?.spaceGaps) object.spaceGaps = paintStyles[itemIndex].spaceGaps;
    const spaceBefore = Boolean(paintStyles[itemIndex]?.spaceBefore);
    const paintRuns = paintStyles[itemIndex]?.paintRuns;
    if (paintRuns) {
      splitByPaint(object, paintRuns).forEach((part, index) => (
        extracted.push({ object: part, itemIndex, spaceBefore: index === 0 && spaceBefore })
      ));
    } else {
      extracted.push({ object, itemIndex, spaceBefore });
    }
  }
  const objects = joinWordsSplitAtSpaces(extracted, content.items);
  for (const object of objects) {
    // The calibration compares upright boxes, so it cannot judge rotated text.
    const calibratable = !object.invisible && !isRotatedText(object);
    object.textOpacity = calibratable ? calibrateTextOpacity(canvas, object) : 1;
  }
  return groupTextObjectsIntoParagraphs(objects);
}

/**
 * One run per stretch of `object`'s text painted alike (`paintRuns`), each
 * placed where the PDF painted it or, where that is not known, by its share
 * of the run's natural width; along the run's baseline, rotated or not.
 */
function splitByPaint(object, paintRuns) {
  const natural = (text) => sourceTextWidth(object, text) || text.length;
  const total = natural(object.text);
  const angle = (Number(object.textRotation) || 0) * Math.PI / 180;
  const placed = paintRuns.every((run) => Number.isFinite(run.offset) && Number.isFinite(run.share));
  return paintRuns.map(({ from, to, color, invisible, offset, share }) => {
    const text = object.text.slice(from, to);
    const distance = object.w * (placed ? offset : natural(object.text.slice(0, from)) / total);
    const x = object.x + distance * Math.cos(angle);
    const y = object.y + distance * Math.sin(angle);
    const w = Math.max(4, object.w * (placed ? share : natural(text) / total));
    const part = { ...object, id: uid(), text, x, y, w, color, sourceX: x, sourceY: y, sourceW: w };
    delete part.spaceGaps;
    delete part.invisible;
    if (invisible) part.invisible = true;
    return part;
  });
}

/** Letters short enough that letter spacing could not be measured in them. */
const UNMEASURED_LETTERS = 4;

/**
 * Join text runs that PDF.js split at a space the PDF painted: in text
 * condensed enough that the space is narrower than PDF.js expects, it makes
 * every word an item of its own, with the space as an item in between. Left
 * apart, the words would be redrawn without the spaces between them. `runs`
 * are `{ object, itemIndex, spaceBefore }` in the order of `items`;
 * `spaceBefore` tells whether the PDF painted a space before the run.
 */
function joinWordsSplitAtSpaces(runs, items) {
  const joined = [];
  let previous = null;
  for (const run of runs) {
    if (previous && isSameLineAfterSpace(previous, run, items)) {
      joinRuns(previous.object, run.object);
      previous.itemIndex = run.itemIndex;
      continue;
    }
    joined.push(run.object);
    previous = run;
  }
  return joined;
}

function isSameLineAfterSpace(first, second, items) {
  // PDF.js also puts in space items of its own; only a space the PDF painted counts.
  if (!second.spaceBefore) return false;
  const between = items.slice(first.itemIndex + 1, second.itemIndex);
  if (!between.length || !between.every((item) => item.str && !item.str.trim())) return false;
  const a = first.object;
  const b = second.object;
  const gap = b.x - (a.x + a.w);
  const lettersOf = (object) => object.text.replace(/\s/gu, "").length;
  const spacingAgrees = Math.abs((a.letterSpacing || 0) - (b.letterSpacing || 0)) < 0.005
    || (!a.letterSpacing && lettersOf(a) < UNMEASURED_LETTERS)
    || (!b.letterSpacing && lettersOf(b) < UNMEASURED_LETTERS);
  return a.fontRawName === b.fontRawName
    && Math.abs(a.fontSize - b.fontSize) < 0.01
    && a.color === b.color
    && Boolean(a.invisible) === Boolean(b.invisible)
    && Math.abs(a.textRotation) < 0.5 && Math.abs(b.textRotation) < 0.5
    && Math.abs(a.y - b.y) < 0.5
    && spacingAgrees
    && gap >= -0.05 * a.fontSize
    && gap <= 0.6 * a.fontSize;
}

/** Append the run `second` to `first`, parted by a space. */
function joinRuns(first, second) {
  const runsOf = (object) => (object.text.trim().match(/\s+/gu) || []).length;
  if (first.spaceGaps || second.spaceGaps) {
    first.spaceGaps = [
      ...(first.spaceGaps || Array(runsOf(first)).fill(null)),
      null,
      ...(second.spaceGaps || Array(runsOf(second)).fill(null)),
    ];
  }
  const lettersOf = (object) => object.text.replace(/\s/gu, "").length;
  if (!first.letterSpacing || (second.letterSpacing && lettersOf(second) > lettersOf(first))) {
    if (second.letterSpacing) first.letterSpacing = second.letterSpacing;
  }
  first.text = `${first.text.trimEnd()} ${second.text.trimStart()}`;
  first.w = second.x + second.w - first.x;
  first.sourceW = first.w;
  const naturalWidth = sourceTextWidth(first, first.text);
  first.textScaleX = naturalWidth > 0 ? clamp(first.w / naturalWidth, 0.5, 2) : 1;
}

/**
 * Mark text as right-aligned when at least three runs on the page share its
 * right edge but start at different left edges (typical for number columns).
 */
export function inferTextAlignments(pageObjects) {
  const textObjects = pageObjects.filter((object) => object.type === "pdfText" && !object.deleted);

  for (const object of textObjects) {
    // A paragraph's lines end at a shared margin by nature (most of all when justified); that is not a column of numbers.
    if (object.restoredFromEditMap || object.paragraphLines?.length > 1) continue;
    const rightEdge = object.sourceX + object.sourceW;
    const peers = textObjects.filter((candidate) => (
      Math.abs(candidate.sourceX + candidate.sourceW - rightEdge) <= 3.5
    ));
    if (peers.length < 3) continue;
    const leftEdges = peers.map((candidate) => candidate.sourceX);
    if (Math.max(...leftEdges) - Math.min(...leftEdges) >= 4) object.align = "right";
  }
}
