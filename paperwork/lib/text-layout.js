/** Text layout helpers that do not depend on any rendering backend. */

export function isMultilineTextObject(object) {
  return Boolean(
    object?.multiline
    || object?.paragraphLines?.length > 1
    || /[\r\n]/.test(String(object?.text || "")),
  );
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
