/** The properties sidebar for the selected object. */

import { clamp } from "../../lib/geometry.js";
import { FONT_SIZE_MAX, FONT_SIZE_MIN, NEW_TEXT_COLOR } from "../constants.js";
import { commit, snapshot } from "../history.js";
import { describeObject, isImportedObject, isTextObject, usesMatchedStyle } from "../object-types.js";
import { selectedObject, state } from "../state.js";
import { collapseDetectedRow, getDetectedRow, getDetectedTableGeometry } from "../table-rows.js";
import { applyTextStyle, parseTextStyleDescriptor, textStyleDescriptor } from "../text-style.js";
import { $, escapeHtml } from "../utils/dom.js";
import { fitPdfTextBox } from "./text-preview.js";
import { toast } from "./toast.js";

/** Rebuild the properties panel for the current selection. */
export function renderProperties() {
  const panel = $("#properties");
  const object = selectedObject();
  if (!object) {
    panel.className = "panel-empty";
    panel.innerHTML = state.pdfDoc
      ? `<strong>Inspect PDF elements</strong><br><br>Hover and click text, images, table borders, lines, or vector shapes.<div class="secure-note">Export rebuilds visible text as genuine PDF text and omits deleted source glyphs.</div>`
      : "Select an object to edit its properties.";
    return;
  }

  panel.className = "panel";
  const label = describeObject(object);
  let html = `<div class="group-label" style="margin-bottom:12px">${label}</div>
    <div class="property-grid geometry-grid">
      <div class="field"><label>X</label><input data-prop="x" type="number" value="${Math.round(object.x)}"></div>
      <div class="field"><label>Y</label><input data-prop="y" type="number" value="${Math.round(object.y)}"></div>
      <div class="field"><label>Width</label><input data-prop="w" type="number" value="${Math.round(object.w)}"></div>
      <div class="field"><label>Height</label><input data-prop="h" type="number" value="${Math.round(object.h)}"></div>
    </div>`;

  if (object.flattenedRegion) {
    html += `<div class="secure-note">This PDF page is a flattened image. This visual region can be moved, resized, or removed, but its text cannot be recovered without OCR.</div>`;
  }

  if (isTextObject(object)) {
    const showsOpacity = usesMatchedStyle(object);
    const opacityField = showsOpacity
      ? `<div class="field"><label>Opacity</label><input data-prop="textOpacityPercent" type="number" min="10" max="100" step="1" value="${Math.round((object.textOpacity ?? 1) * 100)}"></div>`
      : "";
    html += `<div class="field"><label>Text</label><textarea data-prop="text" rows="4">${escapeHtml(object.text)}</textarea></div>
      <div class="property-grid text-control-grid${showsOpacity ? " has-opacity" : ""}">
        <div class="field"><label>Font size</label><input data-prop="fontSize" type="number" min="${FONT_SIZE_MIN}" max="${FONT_SIZE_MAX}" value="${object.fontSize}"></div>
        <div class="field"><label>Color</label><input data-prop="color" type="color" value="${object.color}"></div>
        ${opacityField}
      </div>
      <div class="field"><label>Alignment</label><select data-prop="align">
        <option ${object.align === "left" ? "selected" : ""}>left</option>
        <option ${object.align === "center" ? "selected" : ""}>center</option>
        <option ${object.align === "right" ? "selected" : ""}>right</option>
      </select></div>
      <div class="field"><label>Reusable text style</label><textarea data-text-style rows="5" spellcheck="false">${escapeHtml(textStyleDescriptor(object))}</textarea></div>
      <div class="text-style-actions">
        <button class="btn" data-action="copy-text-style">Copy style</button>
        <button class="btn" data-action="apply-text-style">Apply style</button>
      </div>
      <p class="helper">Copy this string from existing PDF text, paste it into another text box, then apply it. It includes the font, size, color, alignment, width scaling, baseline, and ink opacity.</p>`;
    if (object.type === "pdfText") {
      html += `<p class="helper">Matched from PDF: ${escapeHtml(object.fontDisplayName || object.fontFamily || "embedded font")}, ${object.fontWeight >= 700 ? "bold" : "regular"}, ${escapeHtml(object.color || NEW_TEXT_COLOR)}. Ink opacity is calibrated from the original rendered pixels.</p>`;
    } else if (object.matchedTextStyle) {
      html += `<p class="helper">Using a copied PDF text style. The exact embedded font is reused while it is available in the opened PDF; otherwise the named fallback family is used.</p>`;
    }
  }
  if (object.type === "whiteout") {
    html += `<div class="field"><label>Cover color</label><input data-prop="color" type="color" value="${object.color}"></div>`;
  }

  html += `<div class="property-actions">
    <button class="btn" data-action="cancel-properties">Cancel</button>
    <button class="btn primary" data-action="apply-properties">Apply</button>
  </div>`;

  if (object.type === "pdfImage") html += `<button class="btn" data-action="replace-image" style="width:100%">Replace image</button>`;
  if (object.type === "pdfGraphic") html += `<p class="helper">This is a painted vector region. You can move, resize, or remove it; its internal PDF path is not semantic.</p>`;

  const detectedRow = getDetectedRow(object);
  const detectedTable = getDetectedTableGeometry(object, detectedRow);
  if (detectedTable) {
    html += `<button class="btn danger" data-action="remove-detected-row" style="width:100%;margin-top:10px">Remove detected table row</button>
      <p class="helper">Removes the complete row band, including its upper separator, and shifts every detected row and total below it upward.</p>`;
  }

  if (object.type === "table") {
    html += `<div class="table-actions">
      <button class="btn" data-action="add-row">+ Row</button>
      <button class="btn" data-action="add-col">+ Column</button>
      <button class="btn" data-action="remove-row">− Row</button>
      <button class="btn" data-action="remove-col">− Column</button>
    </div><p class="helper">Double-click a cell to edit it.</p>`;
  }

  html += `<button class="btn danger" data-action="delete" style="width:100%;margin-top:16px">${isImportedObject(object) ? "Remove from PDF" : "Delete object"}</button>`;
  panel.innerHTML = html;
  panel.querySelectorAll("[data-prop]").forEach((input) => {
    const markDirty = () => { input.dataset.dirty = "true"; };
    input.addEventListener("input", markDirty);
    input.addEventListener("change", markDirty);
  });
  panel.querySelectorAll("[data-action]").forEach((button) => {
    button.onclick = () => propertyAction(button.dataset.action, object);
  });
}

/**
 * Copy the panel's field values onto the object.
 * `onlyDirty` skips fields the user has not touched; `preservePastedStyle`
 * keeps untouched typography fields from overwriting a just-pasted style.
 */
function applyPropertyControls(object, { onlyDirty = false, preservePastedStyle = false } = {}) {
  const numeric = new Set(["x", "y", "w", "h", "fontSize", "textOpacityPercent"]);
  const textStyleProperties = new Set(["fontSize", "color", "align", "textOpacityPercent"]);
  $("#properties").querySelectorAll("[data-prop]").forEach((input) => {
    const key = input.dataset.prop;
    const dirty = input.dataset.dirty === "true";
    if (onlyDirty && !dirty) return;
    if (preservePastedStyle && textStyleProperties.has(key) && !dirty) return;
    const value = numeric.has(key) ? Number(input.value) : input.value;
    if (numeric.has(key) && !Number.isFinite(value)) return;
    if (key === "textOpacityPercent") {
      object.textOpacity = clamp(value / 100, 0.1, 1);
      return;
    }
    object[key] = value;
  });
}

function markImportedObjectModified(object) {
  if (!isImportedObject(object)) return;
  object.modified = true;
  object.deleted = false;
}

/** Apply the panel's draft values (and a pasted text style, if any) as one undo step. */
function applyProperties(object) {
  const styleInput = $("#properties [data-text-style]");
  let pastedStyle = null;
  if (styleInput && styleInput.value.trim() !== styleInput.defaultValue.trim()) {
    try {
      pastedStyle = parseTextStyleDescriptor(styleInput.value);
    } catch {
      toast("That text style string is not valid");
      return;
    }
  }
  const before = snapshot();
  if (pastedStyle) applyTextStyle(object, pastedStyle, state.fontFaces);
  applyPropertyControls(object, { preservePastedStyle: Boolean(pastedStyle) });

  const page = state.pages[object.page];
  object.w = clamp(object.w, 1, page.width);
  object.h = clamp(object.h, 1, page.height);
  object.x = clamp(object.x, 0, page.width - object.w);
  object.y = clamp(object.y, 0, page.height - object.h);
  if (object.fontSize !== undefined) object.fontSize = clamp(object.fontSize, FONT_SIZE_MIN, FONT_SIZE_MAX);
  markImportedObjectModified(object);
  if (object.type === "pdfText") fitPdfTextBox(object);

  commit(before);
  toast("Changes applied");
}

/** Run one of the panel's `data-action` buttons against the selected object. */
export function propertyAction(action, object) {
  if (action === "copy-text-style") {
    const input = $("#properties [data-text-style]");
    input.focus();
    input.select();
    const fallback = () => document.execCommand("copy");
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(input.value).catch(fallback);
    } else {
      fallback();
    }
    toast("Text style copied");
    return;
  }
  if (action === "apply-text-style") {
    const before = snapshot();
    try {
      applyTextStyle(object, parseTextStyleDescriptor($("#properties [data-text-style]").value), state.fontFaces);
    } catch {
      toast("That text style string is not valid");
      return;
    }
    applyPropertyControls(object, { onlyDirty: true });
    markImportedObjectModified(object);
    if (object.type === "pdfText") fitPdfTextBox(object);
    commit(before);
    toast("Text style applied");
    return;
  }
  if (action === "apply-properties") {
    applyProperties(object);
    return;
  }
  if (action === "cancel-properties") {
    renderProperties();
    toast("Draft changes discarded");
    return;
  }
  if (action === "replace-image") {
    state.replaceTarget = object.id;
    $("#imageInput").click();
    return;
  }

  const before = snapshot();
  if (action === "delete") {
    if (isImportedObject(object)) {
      object.deleted = true;
      object.modified = true;
      toast("Element removed - Undo restores it");
    } else {
      state.objects = state.objects.filter((candidate) => candidate.id !== object.id);
      toast("Object deleted");
    }
    state.selected = null;
  } else if (action === "remove-detected-row") {
    if (!collapseDetectedRow(object)) {
      toast("A complete table row and its boundaries were not detected");
      return;
    }
    toast("Row removed and rows below shifted upward");
  } else if (action === "add-row") {
    const rowHeight = object.h / object.cells.length;
    object.cells.push(Array(object.cells[0].length).fill(""));
    object.h += rowHeight;
  } else if (action === "remove-row" && object.cells.length > 1) {
    const rowHeight = object.h / object.cells.length;
    object.cells.pop();
    object.h -= rowHeight;
  } else if (action === "add-col") {
    object.cells.forEach((row) => row.push(""));
  } else if (action === "remove-col" && object.cells[0].length > 1) {
    object.cells.forEach((row) => row.pop());
  }

  commit(before);
}
