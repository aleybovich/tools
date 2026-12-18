/** Text layout helpers that do not depend on any rendering backend. */

/**
 * Layout of text boxes added in the editor (as opposed to text matched to the
 * PDF's own typography), in editor pixels / multiples of the font size. The
 * editor stylesheet, the fit-to-content logic, and the exporter must agree on
 * these or the exported text will not sit where it was shown.
 */
export const PLAIN_TEXT_LAYOUT = Object.freeze({
  paddingX: 4,
  paddingY: 2,
  /** Line pitch as a multiple of the font size. */
  lineHeight: 1.2,
  /** Distance from the top of a line to its baseline, as a multiple of the font size. */
  baseline: 0.85,
});

export function isMultilineTextObject(object) {
  return Boolean(
    object?.multiline
    || object?.paragraphLines?.length > 1
    || /[\r\n]/.test(String(object?.text || "")),
  );
}

/** How far a source line may exceed the box before the paragraph is re-wrapped. */
const SOURCE_LINE_FIT_TOLERANCE = 1.02;

/**
 * The line breaks a paragraph had in the source PDF, or null once they no
 * longer apply: the text was edited, or the box was resized.
 */
function sourceLineBreaks(object, text) {
  const lines = object?.paragraphLines;
  if (!(lines?.length > 1)) return null;
  const texts = lines.map((line) => String(line?.text || "").trim()).filter(Boolean);
  const joined = texts.join(" ").replace(/[\t ]+/g, " ");
  if (joined.normalize("NFC") !== text.normalize("NFC")) return null;
  if (Number.isFinite(object.sourceW) && Math.abs(object.w - object.sourceW) > 1) return null;
  // The text can come composed where the source had accents apart (see `resolveFont`).
  return joined === text ? texts : texts.map((line) => line.normalize("NFC"));
}

/**
 * Break a wrapping text object's text into lines. A paragraph detected in the
 * PDF keeps its original breaks while they still fit, so untouched paragraphs
 * are not reflowed by small differences in font measurement.
 */
export function layoutWrappedText(object, text, maximumWidth, measureText) {
  const source = sourceLineBreaks(object, text);
  // An untouched paragraph fits as it is; measuring it in another font could only say otherwise by mistake.
  if (source && object.type === "pdfText" && !object.modified) return source;
  if (source?.every((line) => measureText(line) <= maximumWidth * SOURCE_LINE_FIT_TOLERANCE)) return source;
  return wrapTextLines(text, maximumWidth, measureText);
}

/**
 * Wrap text with an injected width-measurement function. Explicit newlines are
 * preserved, and an overlong word is split only when it cannot fit by itself.
 */
export function wrapTextLines(text, maximumWidth, measureText) {
  const lines = [];
  const splitLongWord = (word) => {
    const parts = [];
    let part = "";
    for (const character of word) {
      const next = `${part}${character}`;
      if (part && measureText(next) > maximumWidth) {
        parts.push(part);
        part = character;
      } else {
        part = next;
      }
    }
    if (part || !parts.length) parts.push(part);
    return parts;
  };

  for (const paragraph of String(text).replace(/\r\n?/g, "\n").split("\n")) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push("");
      continue;
    }
    let line = "";
    for (const word of words) {
      const pieces = measureText(word) > maximumWidth ? splitLongWord(word) : [word];
      for (const piece of pieces) {
        const next = line ? `${line} ${piece}` : piece;
        if (line && measureText(next) > maximumWidth) {
          lines.push(line);
          line = piece;
        } else {
          line = next;
        }
      }
    }
    lines.push(line);
  }
  return lines;
}
