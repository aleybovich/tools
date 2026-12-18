/** Entry point: wires the DOM to the editor modules. */

import { previewFont } from "./canvas-text.js";
import { deleteObject } from "./commands.js";
import { exportPdf } from "./export.js";
import { redo, undo } from "./history.js";
import { loadPdf, PasswordProtectedError } from "./pdf/loader.js";
import { onSubstituteFontLoaded } from "./preview-fonts.js";
import { InvalidProjectError, openProject, saveProject } from "./project.js";
import { notify, select, selectedObject, state, subscribe } from "./state.js";
import { $ } from "./utils/dom.js";
import { chooseImage, initInsertControls, openTableDialog } from "./ui/insert.js";
import { initPointerInteractions } from "./ui/pointer.js";
import { renderProperties } from "./ui/properties-panel.js";
import { renderObjects, renderSelection } from "./ui/renderer.js";
import { fitTextBox } from "./ui/text-preview.js";
import { toast } from "./ui/toast.js";
import { initToolbar, setTool } from "./ui/tools.js";
import { applyZoom, initZoomControls } from "./ui/zoom.js";

function renderDocumentChrome() {
  const pageCount = state.pdfDoc?.numPages ?? 0;
  $("#empty").hidden = Boolean(state.pdfDoc);
  $("#exportBtn").disabled = !state.pdfDoc;
  $("#pageLabel").textContent = `${pageCount} page${pageCount === 1 ? "" : "s"}`;
  applyZoom();
}

function renderHistoryButtons() {
  $("#undoBtn").disabled = !state.history.length;
  $("#redoBtn").disabled = !state.future.length;
}

subscribe((change) => {
  if (change.document) renderDocumentChrome();
  if (change.objects) renderObjects();
  else if (change.selection) renderSelection();
  if (change.document || change.objects || change.selection) renderProperties();
  if (change.history) renderHistoryButtons();
});

// Text typed before its substitute font arrived was measured in the browser's default font.
onSubstituteFontLoaded((family) => {
  // An open text editor fits and redraws its text when it closes; redrawing now would close it.
  if ($(".object.editing")) return;
  for (const object of state.objects) {
    const redrawn = object.type === "text" || (object.type === "pdfText" && object.modified);
    if (redrawn && !object.deleted && previewFont(object).family.includes(`"${family}"`)) fitTextBox(object);
  }
  notify({ objects: true });
});

const isPdfFile = (file) => file.type === "application/pdf" || /\.pdf$/i.test(file.name);

/**
 * An export reads the open document for a while, so another one must not
 * replace it meanwhile: no document is opened during an export, and none is
 * exported while one is still being opened.
 */
let exporting = false;
let documentsOpening = 0;

function refuseWhileExporting() {
  if (exporting) toast("Wait for the export to finish before opening another document");
  return exporting;
}

/** Run `open` (a function opening a document) with exporting held off until it is done. */
async function whileOpening(open) {
  documentsOpening += 1;
  try {
    return await open();
  } finally {
    documentsOpening -= 1;
  }
}

async function openPdfFile(file) {
  if (refuseWhileExporting()) return;
  toast("Opening PDF...");
  try {
    // Reading the file is part of opening: an export started meanwhile would lose its document.
    const loaded = await whileOpening(async () => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      return loadPdf(bytes, file.name.replace(/\.pdf$/i, ""));
    });
    if (!loaded) return;
    const rasterNote = loaded.flattenedRegionCount
      ? ` (${loaded.flattenedRegionCount} recovered from flattened page pixels)`
      : "";
    toast(`Ready - ${loaded.elementCount} PDF elements are selectable${rasterNote}`);
  } catch (error) {
    console.error(error);
    toast(error instanceof PasswordProtectedError ? error.message : "Could not open this PDF");
  }
}

async function openProjectFile(file) {
  if (refuseWhileExporting()) return;
  toast("Opening project...");
  try {
    await whileOpening(() => openProject(file));
    toast("Project reopened");
  } catch (error) {
    console.error(error);
    toast(error instanceof InvalidProjectError ? error.message : "Could not open this project");
  }
}

/** Call `open` with the chosen file, and reset the input so the same file can be chosen again. */
function onFileChosen(input, open) {
  const file = input.files[0];
  input.value = "";
  if (file) open(file);
}

function onSaveProject() {
  if (!state.pdfBytes) {
    toast("Open a PDF first");
    return;
  }
  saveProject();
  toast("Editable project saved");
}

async function onExport() {
  if (!state.pdfBytes || exporting) return;
  if (documentsOpening) {
    toast("Wait for the document to finish opening before exporting");
    return;
  }
  const button = $("#exportBtn");
  toast("Building sanitized editable PDF...");
  button.disabled = true;
  exporting = true;
  try {
    const { unsupportedCharacters, substitutedFonts } = await exportPdf();
    if (unsupportedCharacters.length) {
      toast(`Exported, but no font could draw: ${unsupportedCharacters.slice(0, 12).join(" ")} (shown as ?)`);
    } else if (substitutedFonts.length) {
      const list = substitutedFonts.slice(0, 3).map(({ from, to }) => `${from} → ${to}`).join("; ");
      toast(`Exported. Some text could not keep its font: ${list}`);
    } else {
      toast("Sanitized editable PDF exported");
    }
  } catch (error) {
    console.error(error);
    toast(error?.message || "Export failed");
  } finally {
    exporting = false;
    button.disabled = !state.pdfDoc;
  }
}

/** Whether a key press is being typed into a control rather than aimed at the page. */
function isTypingTarget(target) {
  return target.isContentEditable || target.matches("input, textarea, select");
}

function onKeyDown(event) {
  if (isTypingTarget(event.target) || $("#tableDialog").open) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
    event.preventDefault();
    if (event.shiftKey) redo();
    else undo();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
    event.preventDefault();
    redo();
    return;
  }
  if (event.key === "Delete" || event.key === "Backspace") {
    const object = selectedObject();
    if (object) {
      event.preventDefault();
      deleteObject(object);
    }
  }
  if (event.key === "Escape") {
    select(null);
    setTool("select");
  }
}

function initFileDrop() {
  const stage = $("#stage");
  for (const name of ["dragenter", "dragover"]) {
    stage.addEventListener(name, (event) => {
      event.preventDefault();
      stage.classList.add("drop-active");
    });
  }
  for (const name of ["dragleave", "drop"]) {
    stage.addEventListener(name, (event) => {
      event.preventDefault();
      stage.classList.remove("drop-active");
    });
  }
  stage.addEventListener("drop", (event) => {
    const file = event.dataTransfer.files[0];
    if (!file) return;
    if (isPdfFile(file)) openPdfFile(file);
    else if (/\.paperwork$/i.test(file.name)) openProjectFile(file);
    else toast("Drop a PDF or a .paperwork project");
  });
}

function init() {
  initToolbar({ image: () => chooseImage(), table: openTableDialog });
  initZoomControls();
  initPointerInteractions();
  initInsertControls();
  initFileDrop();

  const pdfInput = $("#pdfInput");
  const projectInput = $("#projectInput");
  $("#loadPdfBtn").addEventListener("click", () => pdfInput.click());
  $("#emptyChooseBtn").addEventListener("click", () => pdfInput.click());
  pdfInput.addEventListener("change", () => onFileChosen(pdfInput, openPdfFile));

  $("#saveProjectBtn").addEventListener("click", onSaveProject);
  $("#openProjectBtn").addEventListener("click", () => projectInput.click());
  projectInput.addEventListener("change", () => onFileChosen(projectInput, openProjectFile));

  $("#exportBtn").addEventListener("click", onExport);
  $("#undoBtn").addEventListener("click", undo);
  $("#redoBtn").addEventListener("click", redo);
  document.addEventListener("keydown", onKeyDown);

  renderProperties();
}

init();
