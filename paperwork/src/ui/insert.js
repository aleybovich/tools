/** Adding images and tables, and replacing images detected in the PDF. */

import { clamp } from "../../lib/geometry.js";
import { pushHistory, snapshot } from "../history.js";
import { createImageObject, createTableObject } from "../object-factory.js";
import { findObject, notify, state } from "../state.js";
import { $, readFileAsDataUrl } from "../utils/dom.js";
import { toast } from "./toast.js";
import { setTool } from "./tools.js";

const MAX_TABLE_ROWS = 30;
const MAX_TABLE_COLUMNS = 12;

/** Add the chosen image to the document, or swap it into the PDF image awaiting replacement. */
async function onImageChosen(event) {
  const file = event.target.files[0];
  if (!file || !state.pdfDoc) return;
  const source = await readFileAsDataUrl(file);
  const before = snapshot();
  if (state.replaceTarget) {
    const object = findObject(state.replaceTarget);
    if (object) {
      object.src = source;
      object.modified = true;
      object.deleted = false;
      state.selected = object.id;
    }
    state.replaceTarget = null;
  } else {
    const object = createImageObject(0, source, file.name);
    state.objects.push(object);
    state.selected = object.id;
  }
  pushHistory(before);
  notify({ objects: true, selection: true });
  event.target.value = "";
}

function closeTableDialog() {
  $("#tableModal").classList.remove("open");
  setTool("select");
}

function onTableConfirmed() {
  if (!state.pdfDoc) {
    toast("Open a PDF first");
    return;
  }
  const rows = clamp(Number($("#tableRows").value), 1, MAX_TABLE_ROWS);
  const columns = clamp(Number($("#tableCols").value), 1, MAX_TABLE_COLUMNS);
  const before = snapshot();
  const object = createTableObject(0, rows, columns);
  state.objects.push(object);
  state.selected = object.id;
  pushHistory(before);
  closeTableDialog();
  notify({ objects: true, selection: true });
}

export function initInsertControls() {
  $("#imageInput").addEventListener("change", onImageChosen);
  $("#cancelTable").addEventListener("click", closeTableDialog);
  $("#confirmTable").addEventListener("click", onTableConfirmed);
}
