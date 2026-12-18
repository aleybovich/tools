/** Entry point: wires the DOM to the editor modules. */

import { exportPdf } from "./export.js";
import { redo, undo } from "./history.js";
import { loadPdf } from "./pdf/loader.js";
import { openProject, saveProject } from "./project.js";
import { select, selectedObject, state, subscribe } from "./state.js";
import { $ } from "./utils/dom.js";
import { initInsertControls } from "./ui/insert.js";
import { initPointerInteractions } from "./ui/pointer.js";
import { propertyAction, renderProperties } from "./ui/properties-panel.js";
import { renderObjects, renderSelection } from "./ui/renderer.js";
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
  if (change.objects || change.selection) renderProperties();
  if (change.history) renderHistoryButtons();
});

async function openPdfFile(file) {
  try {
    const { elementCount, flattenedRegionCount } = await loadPdf(file);
    const rasterNote = flattenedRegionCount
      ? ` (${flattenedRegionCount} recovered from flattened page pixels)`
      : "";
    toast(`Ready - ${elementCount} PDF elements are selectable${rasterNote}`);
  } catch (error) {
    console.error(error);
    toast("Could not open this PDF");
  }
}

async function onProjectChosen(event) {
  try {
    await openProject(event.target.files[0]);
    toast("Project reopened");
  } catch (error) {
    console.error(error);
    toast("Invalid project file");
  }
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
  if (!state.pdfBytes) return;
  const button = $("#exportBtn");
  toast("Building sanitized editable PDF...");
  button.disabled = true;
  try {
    await exportPdf();
    toast("Sanitized editable PDF exported");
  } catch (error) {
    console.error(error);
    toast(error?.message || "Export failed");
  } finally {
    button.disabled = false;
  }
}

function onKeyDown(event) {
  if (event.target.matches("input,textarea,[contenteditable=true]")) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
    event.preventDefault();
    if (event.shiftKey) redo();
    else undo();
  }
  if (event.key === "Delete" || event.key === "Backspace") {
    const object = selectedObject();
    if (object) propertyAction("delete", object);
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
    if (file?.type === "application/pdf") openPdfFile(file);
  });
}

function init() {
  initToolbar();
  initZoomControls();
  initPointerInteractions();
  initInsertControls();
  initFileDrop();

  const pdfInput = $("#pdfInput");
  $("#loadPdfBtn").addEventListener("click", () => pdfInput.click());
  $("#emptyChooseBtn").addEventListener("click", () => pdfInput.click());
  pdfInput.addEventListener("change", () => {
    if (pdfInput.files[0]) openPdfFile(pdfInput.files[0]);
  });

  $("#saveProjectBtn").addEventListener("click", onSaveProject);
  $("#openProjectBtn").addEventListener("click", () => $("#projectInput").click());
  $("#projectInput").addEventListener("change", onProjectChosen);

  $("#exportBtn").addEventListener("click", onExport);
  $("#undoBtn").addEventListener("click", undo);
  $("#redoBtn").addEventListener("click", redo);
  document.addEventListener("keydown", onKeyDown);
}

init();
