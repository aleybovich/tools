/** Adding images and tables, and replacing images detected in the PDF. */

import { clamp } from "../../lib/geometry.js";
import { clampPositionToPage, markImportedObjectModified } from "../commands.js";
import { pushHistory, snapshot } from "../history.js";
import { createImageObject, createTableObject } from "../object-factory.js";
import { findObject, notify, state } from "../state.js";
import { $, loadImage, readFileAsDataUrl } from "../utils/dom.js";
import { toast } from "./toast.js";
import { mostVisiblePageIndex, visibleOriginOfPage } from "./zoom.js";

const MAX_TABLE_ROWS = 30;
const MAX_TABLE_COLUMNS = 12;
/** Offset of newly inserted objects from the visible corner of the page. */
const INSERT_MARGIN = 55;
/** Formats PDF-lib can embed as-is; anything else is converted to PNG on import. */
const EMBEDDABLE_IMAGE = /^data:image\/(png|jpe?g)[;,]/i;

/** Id of the PDF image the next chosen file replaces, or null to add a new image. */
let replaceTargetId = null;

/** Where to put an object that is not placed by clicking: near the top-left of what is on screen. */
function insertionPoint() {
  const pageIndex = mostVisiblePageIndex();
  const origin = visibleOriginOfPage(pageIndex);
  return { pageIndex, x: origin.x + INSERT_MARGIN, y: origin.y + INSERT_MARGIN };
}

function addObject(object) {
  const before = snapshot();
  Object.assign(object, clampPositionToPage(object, state.pages[object.page]));
  state.objects.push(object);
  state.selected = object.id;
  pushHistory(before);
  notify({ objects: true, selection: true });
}

/** Read an image file as a data URL in a format the exporter can embed. */
async function readEmbeddableImage(file) {
  const original = await readFileAsDataUrl(file);
  const image = await loadImage(original);
  const naturalWidth = image.naturalWidth || 300;
  const naturalHeight = image.naturalHeight || 150;
  if (EMBEDDABLE_IMAGE.test(original)) return { src: original, naturalWidth, naturalHeight };

  const canvas = document.createElement("canvas");
  canvas.width = naturalWidth;
  canvas.height = naturalHeight;
  canvas.getContext("2d").drawImage(image, 0, 0, naturalWidth, naturalHeight);
  return { src: canvas.toDataURL("image/png"), naturalWidth, naturalHeight };
}

function replaceImage(object, src) {
  const before = snapshot();
  object.src = src;
  markImportedObjectModified(object);
  state.selected = object.id;
  pushHistory(before);
  notify({ objects: true, selection: true });
}

async function onImageChosen(event) {
  const input = event.target;
  const file = input.files[0];
  const target = replaceTargetId && findObject(replaceTargetId);
  replaceTargetId = null;
  // Reset so choosing the same file again still fires a change event.
  input.value = "";
  if (!file || !state.pdfDoc) return;

  let image;
  try {
    image = await readEmbeddableImage(file);
  } catch (error) {
    console.error(error);
    toast("That image could not be read");
    return;
  }
  if (target) {
    replaceImage(target, image.src);
    return;
  }
  const { pageIndex, x, y } = insertionPoint();
  addObject(createImageObject(pageIndex, { x, y }, { ...image, name: file.name }));
}

/** Open the file picker to add an image, or to replace the PDF image with id `replaceId`. */
export function chooseImage(replaceId = null) {
  replaceTargetId = replaceId;
  $("#imageInput").click();
}

export function openTableDialog() {
  $("#tableDialog").showModal();
}

const integerInRange = (value, minimum, maximum) => clamp(Math.round(Number(value)) || minimum, minimum, maximum);

function onTableDialogClosed(event) {
  const dialog = event.target;
  if (dialog.returnValue !== "confirm" || !state.pdfDoc) return;
  const rows = integerInRange($("#tableRows").value, 1, MAX_TABLE_ROWS);
  const columns = integerInRange($("#tableCols").value, 1, MAX_TABLE_COLUMNS);
  const { pageIndex, x, y } = insertionPoint();
  addObject(createTableObject(pageIndex, { x, y }, rows, columns));
}

export function initInsertControls() {
  $("#imageInput").addEventListener("change", onImageChosen);
  $("#tableDialog").addEventListener("close", onTableDialogClosed);
}
