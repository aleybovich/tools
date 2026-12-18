/**
 * Project files (`.paperwork`): the source PDF plus the editor's object list,
 * so an editing session can be resumed later.
 */

import { PROJECT_FORMAT, PROJECT_VERSION } from "./constants.js";
import { loadPdf } from "./pdf/loader.js";
import { notify, state } from "./state.js";
import { $, downloadBlob } from "./utils/dom.js";

/** Projects before this version did not store text appearance; it is re-detected from the PDF. */
const FIRST_VERSION_WITH_SAVED_APPEARANCE = 6;
/** Projects before this version stored paragraphs with hard line breaks. */
const FIRST_VERSION_WITH_REFLOWED_PARAGRAPHS = 7;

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
  "textOpacity",
  "align",
];

/** File-system-safe name derived from the document title. */
export function safeFileName() {
  return ($("#docName").value || "document").replace(/[^a-z0-9._-]+/gi, "-");
}

export function saveProject() {
  const project = {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    name: $("#docName").value,
    pdf: Array.from(state.pdfBytes),
    objects: state.objects,
  };
  downloadBlob(new Blob([JSON.stringify(project)], { type: "application/json" }), `${safeFileName()}.paperwork`);
}

/**
 * PDF.js assigns font-face names per session, so saved objects must be
 * pointed at the families registered for the document as it is open now.
 */
function rehydrateEmbeddedFonts(objects, fontFaces) {
  for (const object of objects) {
    if ((object.type !== "pdfText" && object.type !== "text") || !object.fontRawName) continue;
    const currentFamily = fontFaces[object.fontRawName];
    if (currentFamily) {
      object.fontCssFamily = currentFamily;
      object.usesEmbeddedFont = true;
    }
  }
}

/** Upgrade objects saved by older project versions using what was detected in the PDF. */
function migrateProjectObjects(savedObjects, detectedObjects, projectVersion) {
  const detectedText = detectedObjects.filter((object) => object.type === "pdfText");

  return savedObjects.map((savedObject) => {
    const needsReflow = savedObject.type === "pdfText"
      && savedObject.multiline
      && savedObject.paragraphLines?.length > 1
      && projectVersion < FIRST_VERSION_WITH_REFLOWED_PARAGRAPHS;
    const saved = needsReflow
      ? { ...savedObject, text: String(savedObject.text || "").replace(/\s*[\r\n]+\s*/g, " ") }
      : savedObject;
    if (saved.type !== "pdfText" || projectVersion >= FIRST_VERSION_WITH_SAVED_APPEARANCE) return saved;
    const match = detectedText.find((candidate) => (
      candidate.page === saved.page
      && Math.abs(candidate.sourceX - saved.sourceX) <= 2
      && Math.abs(candidate.sourceY - saved.sourceY) <= 2
    ));
    if (!match) return saved;
    APPEARANCE_KEYS.forEach((key) => { saved[key] = match[key]; });
    return saved;
  });
}

/** Open a project file: load its PDF, then replace the detected objects with the saved ones. */
export async function openProject(file) {
  const project = JSON.parse(await file.text());
  if (project.format !== PROJECT_FORMAT) throw new Error("Invalid project");
  await loadPdf({ name: `${project.name}.pdf` }, new Uint8Array(project.pdf));
  state.objects = migrateProjectObjects(project.objects || [], state.objects, project.version || 1);
  rehydrateEmbeddedFonts(state.objects, state.fontFaces);
  $("#docName").value = project.name;
  notify({ objects: true });
}
