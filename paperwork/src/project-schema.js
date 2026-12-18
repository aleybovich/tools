/**
 * Validation of objects read from a project file.
 *
 * A project file is untrusted input: its values end up in the DOM, in CSS,
 * and in the exported PDF. Only known object types and fields are kept, and
 * every field is checked against the shape the editor expects.
 */

import { TEXT_ALIGNMENTS } from "./constants.js";
import { uid } from "./utils/id.js";

const OBJECT_TYPES = new Set(["text", "pdfText", "whiteout", "image", "pdfImage", "pdfGraphic", "table", "rowCollapse"]);
const MAX_NAME_LENGTH = 200;
const MAX_TABLE_ROWS = 200;
const MAX_TABLE_COLUMNS = 50;
/** Most word gaps one line of text can carry. */
const MAX_SPACE_GAPS = 2000;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const IMAGE_DATA_URL = /^data:image\/(png|jpe?g|gif|webp|bmp);base64,[a-z0-9+/]+=*$/i;
const SAFE_ID = /^[\w-]{1,80}$/;

const finiteNumber = (value) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const boolean = (value) => (typeof value === "boolean" ? value : undefined);
const string = (value) => (typeof value === "string" ? value : undefined);
const shortString = (value) => (typeof value === "string" ? value.slice(0, MAX_NAME_LENGTH) : undefined);
const oneOf = (allowed) => (value) => (allowed.includes(value) ? value : undefined);

function cells(value) {
  if (!Array.isArray(value) || !value.length || !Array.isArray(value[0]) || !value[0].length) return undefined;
  const columns = Math.min(value[0].length, MAX_TABLE_COLUMNS);
  return value.slice(0, MAX_TABLE_ROWS).map((row) => (
    Array.from({ length: columns }, (_, column) => String((Array.isArray(row) ? row[column] : "") ?? ""))
  ));
}

/** Gaps between words, in ems, or null for a painted space (see `insertedSpaces` in detection). */
function spaceGaps(value) {
  if (!Array.isArray(value) || value.length > MAX_SPACE_GAPS) return undefined;
  const gaps = value.map((gap) => (gap === null ? null : finiteNumber(gap)));
  return gaps.every((gap) => gap !== undefined) && gaps.some((gap) => gap !== null) ? gaps : undefined;
}

function paragraphLines(value) {
  if (!Array.isArray(value)) return undefined;
  const lines = value.map((line) => ({
    text: string(line?.text) ?? "",
    x: finiteNumber(line?.x),
    y: finiteNumber(line?.y),
    w: finiteNumber(line?.w),
    h: finiteNumber(line?.h),
    baseline: finiteNumber(line?.baseline),
    letterSpacing: finiteNumber(line?.letterSpacing),
    spaceGaps: spaceGaps(line?.spaceGaps),
  }));
  return lines.every((line) => [line.x, line.y, line.w, line.h].every((n) => n !== undefined)) ? lines : undefined;
}

/** Every field an object may carry, with the check that admits its value. */
const FIELD_VALIDATORS = {
  x: finiteNumber,
  y: finiteNumber,
  w: finiteNumber,
  h: finiteNumber,
  sourceX: finiteNumber,
  sourceY: finiteNumber,
  sourceW: finiteNumber,
  sourceH: finiteNumber,
  text: string,
  fontSize: finiteNumber,
  color: (value) => (HEX_COLOR.test(value) ? value.toLowerCase() : undefined),
  fontRawName: shortString,
  fontDisplayName: shortString,
  fontFamily: shortString,
  fontCssFamily: shortString,
  fontWeight: finiteNumber,
  fontStyle: oneOf(["normal", "italic", "oblique"]),
  usesEmbeddedFont: boolean,
  baselineOffset: finiteNumber,
  fontAscent: finiteNumber,
  fontDescent: finiteNumber,
  textScaleX: finiteNumber,
  letterSpacing: finiteNumber,
  spaceGaps,
  textOpacity: finiteNumber,
  textRotation: finiteNumber,
  lineHeight: finiteNumber,
  align: oneOf(TEXT_ALIGNMENTS),
  multiline: boolean,
  paragraphLines,
  matchedTextStyle: boolean,
  invisible: boolean,
  modified: boolean,
  deleted: boolean,
  flattenedRegion: boolean,
  restoredFromEditMap: boolean,
  src: (value) => (typeof value === "string" && IMAGE_DATA_URL.test(value) ? value : undefined),
  name: shortString,
  cells,
  cutTop: finiteNumber,
  cutBottom: finiteNumber,
  tableBottom: finiteNumber,
  method: oneOf(["separators", "text"]),
};

/** Fields without which an object of the given type cannot be rendered or exported. */
const REQUIRED_FIELDS = {
  text: ["text", "fontSize"],
  pdfText: ["text", "fontSize"],
  image: ["src"],
  pdfImage: ["src"],
  pdfGraphic: ["src"],
  table: ["cells"],
  rowCollapse: ["cutTop", "cutBottom", "tableBottom"],
};

/** Return a clean copy of one saved object, or null when it cannot be used. */
export function sanitizeProjectObject(saved, pageCount) {
  if (!saved || typeof saved !== "object" || !OBJECT_TYPES.has(saved.type)) return null;
  if (!Number.isInteger(saved.page) || saved.page < 0 || saved.page >= pageCount) return null;

  const object = {
    id: typeof saved.id === "string" && SAFE_ID.test(saved.id) ? saved.id : uid(),
    type: saved.type,
    page: saved.page,
  };
  for (const [key, validate] of Object.entries(FIELD_VALIDATORS)) {
    if (saved[key] === undefined || saved[key] === null) continue;
    const value = validate(saved[key]);
    if (value !== undefined) object[key] = value;
  }

  const required = ["x", "y", "w", "h", ...(REQUIRED_FIELDS[object.type] ?? [])];
  if (required.some((key) => object[key] === undefined)) return null;
  if (object.w <= 0 || object.h <= 0) return null;
  if (object.fontSize !== undefined && object.fontSize <= 0) return null;
  return object;
}

/** Sanitize a saved object list, dropping entries that are not valid objects. */
export function sanitizeProjectObjects(savedObjects, pageCount) {
  if (!Array.isArray(savedObjects)) return [];
  const seenIds = new Set();
  return savedObjects.flatMap((saved) => {
    const object = sanitizeProjectObject(saved, pageCount);
    if (!object) return [];
    if (seenIds.has(object.id)) object.id = uid();
    seenIds.add(object.id);
    return [object];
  });
}
