/**
 * Project files (`.paperwork`): the source PDF plus the editor's object list,
 * so an editing session can be resumed later.
 */

import { PROJECT_FORMAT, PROJECT_VERSION } from "./constants.js";
import { loadPdf } from "./pdf/loader.js";
import { sanitizeProjectObjects } from "./project-schema.js";
import { notify, state } from "./state.js";
import { base64ToBytes, bytesToBase64 } from "./utils/bytes.js";
import { $, downloadBlob } from "./utils/dom.js";

/** Projects before this version did not store text appearance; it is re-detected from the PDF. */
const FIRST_VERSION_WITH_SAVED_APPEARANCE = 6;
/** Projects before this version stored paragraphs with hard line breaks. */
const FIRST_VERSION_WITH_REFLOWED_PARAGRAPHS = 7;
/** Projects before this version did not store letter spacing; it is re-detected from the PDF. */
const FIRST_VERSION_WITH_LETTER_SPACING = 9;
/** Projects before this version stored text without the mark before overlaid accents; it is re-detected. */
const FIRST_VERSION_WITH_ACCENT_MARKS = 10;

const withoutAccentMarks = (text) => String(text).replace(/\u034f/g, "");

/**
 * Give `saved` the accent marks detection puts in the same text (see
 * `ACCENT_MARK`), where its text is the detected text without them: an
 * untouched run, which must keep redrawing the PDF's accents as accents.
 */
function copyAccentMarks(saved, detected) {
  if (detected.text === saved.text || !detected.text.includes("\u034f")) return;
  if (withoutAccentMarks(detected.text) !== saved.text) return;
  saved.text = detected.text;
  saved.paragraphLines?.forEach((line, index) => {
    const detectedLine = detected.paragraphLines?.[index];
    if (detectedLine && withoutAccentMarks(detectedLine.text) === line.text) line.text = detectedLine.text;
  });
}

const APPEARANCE_KEYS = [
  "color",
  "fontRawName",
  "fontDisplayName",
  "fontFamily",
  "fontCssFamily",
  "fontWeight",
  "fontStyle",
  "usesEmbeddedFont",
  "baselineOffset",
  "fontAscent",
  "fontDescent",
  "textScaleX",
  "letterSpacing",
  "textOpacity",
  "align",
];

/** Thrown when a file is not a project this version of the editor can open. */
export class InvalidProjectError extends Error {
  constructor(message = "Invalid project file") {
    super(message);
    this.name = "InvalidProjectError";
  }
}

/** File-system-safe name derived from the document title. */
export function safeFileName() {
  return ($("#docName").value || "document").replace(/[^a-z0-9._-]+/gi, "-");
}

export function saveProject() {
  const project = {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    name: $("#docName").value,
    pdfBase64: bytesToBase64(state.pdfBytes),
    objects: state.objects,
  };
  downloadBlob(new Blob([JSON.stringify(project)], { type: "application/json" }), `${safeFileName()}.paperwork`);
}

/** The source PDF of a project: base64 since version 8, a plain number array before that. */
function readProjectPdf(project) {
  if (typeof project.pdfBase64 === "string") return base64ToBytes(project.pdfBase64);
  if (Array.isArray(project.pdf)) return new Uint8Array(project.pdf);
  throw new InvalidProjectError("The project does not contain a PDF");
}

/**
 * PDF.js assigns font-face names per session, so saved objects must be
 * pointed at the families registered for the document as it is open now.
 */
function rehydrateEmbeddedFonts(objects, fontFaces) {
  for (const object of objects) {
    if (object.type !== "pdfText" && object.type !== "text") continue;
    const currentFamily = object.fontRawName && fontFaces[object.fontRawName];
    if (currentFamily) {
      object.fontCssFamily = currentFamily;
      object.usesEmbeddedFont = true;
    } else {
      // The saved face name belongs to a past session and may now name a different font.
      delete object.fontCssFamily;
      object.usesEmbeddedFont = false;
    }
  }
}

/**
 * Give text saved without letter spacing the spacing detected for it. The
 * spacing belongs to the horizontal scale it was detected with, so text
 * whose scale has changed since (a new font, a pasted style) gets none.
 */
function copyLetterSpacing(saved, detected) {
  const sameScale = Math.abs((Number(saved.textScaleX) || 1) - (Number(detected.textScaleX) || 1)) < 0.001;
  if (!sameScale) return;
  if (detected.letterSpacing) saved.letterSpacing = detected.letterSpacing;
  saved.paragraphLines?.forEach((line, index) => {
    const detectedLine = detected.paragraphLines?.[index];
    if (detectedLine?.letterSpacing && detectedLine.text === line.text) line.letterSpacing = detectedLine.letterSpacing;
  });
}

/** Upgrade objects saved by older project versions using what was detected in the PDF. */
function migrateProjectObjects(savedObjects, detectedObjects, projectVersion) {
  const detectedText = detectedObjects.filter((object) => object.type === "pdfText");

  return savedObjects.map((saved) => {
    if (saved.type !== "pdfText") return saved;
    const needsReflow = saved.multiline
      && saved.paragraphLines?.length > 1
      && projectVersion < FIRST_VERSION_WITH_REFLOWED_PARAGRAPHS;
    if (needsReflow) saved.text = saved.text.replace(/\s*[\r\n]+\s*/g, " ");
    if (projectVersion >= FIRST_VERSION_WITH_ACCENT_MARKS) return saved;

    const match = detectedText.find((candidate) => (
      candidate.page === saved.page
      && Math.abs(candidate.sourceX - saved.sourceX) <= 2
      && Math.abs(candidate.sourceY - saved.sourceY) <= 2
    ));
    if (!match) return saved;
    copyAccentMarks(saved, match);
    if (projectVersion >= FIRST_VERSION_WITH_LETTER_SPACING) return saved;
    if (projectVersion < FIRST_VERSION_WITH_SAVED_APPEARANCE) {
      APPEARANCE_KEYS.forEach((key) => { saved[key] = match[key]; });
    }
    copyLetterSpacing(saved, match);
    return saved;
  });
}

/** Open a project file: load its PDF, then replace the detected objects with the saved ones. */
export async function openProject(file) {
  let project;
  try {
    project = JSON.parse(await file.text());
  } catch {
    throw new InvalidProjectError();
  }
  if (project?.format !== PROJECT_FORMAT) throw new InvalidProjectError();
  const version = Number(project.version) || 1;
  if (version > PROJECT_VERSION) {
    throw new InvalidProjectError("This project was saved by a newer version of Paperwork");
  }

  const name = typeof project.name === "string" && project.name ? project.name : "Document";
  const loaded = await loadPdf(readProjectPdf(project), name);
  if (!loaded) return;

  const saved = sanitizeProjectObjects(project.objects, state.pages.length);
  state.objects = migrateProjectObjects(saved, state.objects, version);
  rehydrateEmbeddedFonts(state.objects, state.fontFaces);
  notify({ objects: true });
}
