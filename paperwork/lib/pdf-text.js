/**
 * Painting one line of text with a single TJ operator: strings of character
 * codes with numbers between them that move the following text. Shared by
 * every kind of export font, so all of them can widen the gaps between words.
 */

/**
 * Create the painter for one output document.
 *
 * `paintText(pdfPage, { fontKey, pieces, x, y, size, color, opacity,
 * characterSpacing })` draws `pieces` with the baseline starting at (`x`,
 * `y`). A piece is a PDF string of character codes, or a number: extra
 * advance before the next piece, in thousandths of the font size.
 * `characterSpacing` is added after every character, in points.
 */
export function createTextPainter(output, PDFLib) {
  const opacityKeysByPage = new WeakMap();

  const opacityKeyFor = (pdfPage, opacity) => {
    if (!opacityKeysByPage.has(pdfPage)) opacityKeysByPage.set(pdfPage, new Map());
    const keys = opacityKeysByPage.get(pdfPage);
    if (!keys.has(opacity)) {
      const state = output.context.obj({ Type: "ExtGState", ca: opacity, CA: opacity });
      keys.set(opacity, pdfPage.node.newExtGState("GS", state));
    }
    return keys.get(opacity);
  };

  return function paintText(pdfPage, { fontKey, pieces, x = 0, y = 0, size, color, opacity = 1, characterSpacing = 0 }) {
    if (!pieces.length) return;
    const { PDFNumber, PDFOperator, PDFOperatorNames } = PDFLib;
    // TJ numbers are subtracted from the position, so an advance is written negated.
    const operands = pieces.map((piece) => (typeof piece === "number" ? PDFNumber.of(-piece) : piece));
    const operators = [];
    if (opacity < 1) operators.push(PDFLib.setGraphicsState(opacityKeyFor(pdfPage, opacity)));
    operators.push(
      PDFLib.beginText(),
      PDFLib.setFillingColor(color),
      PDFLib.setFontAndSize(fontKey, size),
      PDFLib.moveText(x, y),
    );
    // Character spacing outlives the text object, so it is set back afterwards.
    if (characterSpacing) operators.push(PDFLib.setCharacterSpacing(characterSpacing));
    operators.push(PDFOperator.of(PDFOperatorNames.ShowTextAdjusted, [output.context.obj(operands)]));
    if (characterSpacing) operators.push(PDFLib.setCharacterSpacing(0));
    operators.push(PDFLib.endText());
    pdfPage.pushOperators(...operators);
  };
}

/**
 * The advance, in thousandths of the font size, that stands in for the space
 * after word `index` when `spaceGaps` gives that space a width of its own: a
 * gap the source left between words without painting a space, in ems from
 * the end of one word to the start of the next. Character spacing already
 * follows the last letter, so it is part of that width. Null for an
 * ordinary space.
 */
export function gapAfterWord(spaceGaps, index, characterSpacing, size) {
  const gap = spaceGaps?.[index];
  if (!Number.isFinite(gap)) return null;
  return gap * 1000 - advanceUnits(characterSpacing, size);
}

/** An advance given in points, in thousandths of the font size. */
export const advanceUnits = (points, size) => (points && size > 0 ? points * 1000 / size : 0);

/** Extra advance after a space, in thousandths of the font size, for a word spacing given in points. */
export const wordGapUnits = (wordSpacing, size) => (wordSpacing && size > 0 ? wordSpacing * 1000 / size : 0);
