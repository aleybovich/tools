/** Predicates and labels for the editor's object types. */

/** Text, images, and graphics detected in the source PDF. */
export function isImportedObject(object) {
  return object.type.startsWith("pdf");
}

export function isTextObject(object) {
  return object.type === "text" || object.type === "pdfText";
}

/** Imported raster/vector elements, which are shown as a crop of the page. */
export function isImportedGraphic(object) {
  return object.type === "pdfImage" || object.type === "pdfGraphic";
}

/** Text whose appearance is drawn on a canvas to mimic the source PDF. */
export function usesMatchedStyle(object) {
  return object.type === "pdfText" || Boolean(object.matchedTextStyle);
}

/** Rotations smaller than this (degrees) are treated as upright text. */
const ROTATION_EPSILON = 0.5;

/** Text set at an angle; its box is positioned by the start of its baseline, not its corners. */
export function isRotatedText(object) {
  return Math.abs(Number(object.textRotation) || 0) > ROTATION_EPSILON;
}

export function describeObject(object) {
  switch (object.type) {
    case "pdfText":
      return object.invisible ? "Invisible PDF text layer" : "Existing PDF text";
    case "pdfImage":
      return "Embedded PDF image";
    case "pdfGraphic":
      return object.flattenedRegion ? "Flattened PDF region" : "PDF vector or painted region";
    default:
      return `${object.type} object`;
  }
}
