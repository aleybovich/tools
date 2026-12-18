/** Font-name helpers shared by text extraction and export. */

/** Strip the six-letter subset tag PDF producers prepend ("ABCDEF+Arial" -> "Arial"). */
export function cleanPdfFontName(rawName) {
  return String(rawName || "").replace(/^[A-Z]{6}\+/, "");
}

/** Comparison key for a font name: no subset tag, punctuation, or case. */
export function normalizedFontKey(name) {
  return cleanPdfFontName(name).replace(/[^a-z0-9]/gi, "").toLowerCase();
}
