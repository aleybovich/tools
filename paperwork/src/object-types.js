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

export function describeObject(object) {
  switch (object.type) {
    case "pdfText":
      return "Existing PDF text";
    case "pdfImage":
      return "Embedded PDF image";
    case "pdfGraphic":
      return object.flattenedRegion ? "Flattened PDF region" : "PDF vector or painted region";
    default:
      return `${object.type} object`;
  }
}
