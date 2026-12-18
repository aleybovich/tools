/** Inline editing of text boxes, PDF text, and table cells directly on the page. */

import { isMultilineTextObject } from "../../lib/text-layout.js";
import { pushHistory, restoreSnapshot, snapshot } from "../history.js";
import { isImportedObject } from "../object-types.js";
import { findObject, notify, state } from "../state.js";
import { objectElement, setElementBox } from "./renderer.js";
import { fitTextBox, refreshPdfTextPreview } from "./text-preview.js";
import { toast } from "./toast.js";

/** Remove a text object whose text was deleted entirely. */
function removeEmptiedText(object) {
  if (isImportedObject(object)) {
    object.deleted = true;
    object.modified = true;
  } else {
    state.objects = state.objects.filter((candidate) => candidate.id !== object.id);
  }
  if (state.selected === object.id) state.selected = null;
}

/**
 * Wire the commit/cancel lifecycle shared by the text editors: leaving the
 * editor commits, Escape cancels, and `isCommitKey` decides which Enter
 * presses commit instead of inserting a line break.
 *
 * `before` is the snapshot to return to when the edit is cancelled or turns
 * out to change nothing, so opening and closing an editor leaves no trace.
 */
function bindEditorLifecycle(editor, object, before, isCommitKey) {
  const originalText = object.text;
  let cancelled = false;
  let finished = false;

  editor.addEventListener("blur", () => {
    if (finished) return;
    finished = true;
    const text = editor.value.trimEnd();
    if (cancelled || text === originalText) {
      restoreSnapshot(before, { keepSelection: true });
      return;
    }
    if (text) {
      object.text = text;
      fitTextBox(object);
    } else {
      removeEmptiedText(object);
    }
    pushHistory(before);
    notify({ objects: true, selection: true });
    toast(text ? "Text change applied" : "Empty text removed");
  });
  editor.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      cancelled = true;
      editor.blur();
    } else if (event.key === "Enter" && isCommitKey(event)) {
      event.preventDefault();
      editor.blur();
    }
  });
}

/** Edit a text box that was added in the editor. Enter commits, Shift+Enter breaks the line. */
function startAddedTextEdit(object, before) {
  const element = objectElement(object.id);
  if (!element) return;

  element.classList.add("editing", "modified");
  element.textContent = "";

  const editor = document.createElement("textarea");
  editor.className = "text-inline-editor";
  editor.value = object.text;
  if (object.matchedTextStyle && !isMultilineTextObject(object)) editor.wrap = "off";
  editor.setAttribute("aria-label", "Edit added text");
  element.append(editor);

  bindEditorLifecycle(editor, object, before, (event) => !event.shiftKey);
  editor.focus({ preventScroll: true });
  editor.select();
}

/**
 * Edit text detected in the PDF. Single-line runs are typed into a
 * transparent textarea while a canvas preview shows the result in the PDF's
 * own font; paragraphs are edited in a regular wrapping textarea
 * (Ctrl/Cmd+Enter commits).
 */
function startPdfTextEdit(object, before) {
  const multiline = isMultilineTextObject(object);
  // Switch the object to its redrawn form so the edit previews what export will produce.
  object.modified = true;
  fitTextBox(object);
  notify({ objects: true });
  const element = objectElement(object.id);
  if (!element) return;

  element.classList.add("editing");
  element.textContent = "";
  if (multiline) element.classList.remove("canvas-rendered");

  const editor = document.createElement("textarea");
  editor.className = "pdf-inline-editor";
  editor.value = object.text;
  editor.wrap = multiline ? "soft" : "off";
  editor.classList.toggle("multiline", multiline);
  if (multiline) {
    editor.style.lineHeight = `${Number(object.lineHeight) || object.fontSize * 1.2}px`;
    editor.style.opacity = String(Number.isFinite(object.textOpacity) ? object.textOpacity : 1);
  }
  editor.setAttribute("aria-label", "Edit PDF text");
  editor.spellcheck = false;
  element.append(editor);

  // Paragraphs are rendered by the textarea itself while editing; rewriting
  // its value would reset the caret. Single lines mirror into the preview.
  const syncPreview = () => {
    if (multiline) return;
    const singleLine = editor.value.replace(/[\r\n]+/g, " ");
    if (editor.value !== singleLine) editor.value = singleLine;
    const preview = { ...object, text: singleLine };
    fitTextBox(preview);
    setElementBox(element, preview);
    refreshPdfTextPreview(element, preview, editor);
  };

  editor.addEventListener("input", syncPreview);
  bindEditorLifecycle(editor, object, before, (event) => !multiline || event.ctrlKey || event.metaKey);

  syncPreview();
  editor.focus({ preventScroll: true });
  if (multiline) {
    editor.setSelectionRange(editor.value.length, editor.value.length);
  } else {
    editor.select();
  }
}

/** Open the inline editor for a text or PDF text object. */
export function startTextEdit(id) {
  const object = findObject(id);
  if (!object) return;
  const before = snapshot();
  if (object.type === "pdfText") startPdfTextEdit(object, before);
  else startAddedTextEdit(object, before);
}

/** Edit one cell of an added table in place. Enter or leaving the cell commits, Escape cancels. */
export function startCellEdit(cell, object) {
  const column = [...cell.parentElement.children].indexOf(cell);
  const row = [...cell.parentElement.parentElement.children].indexOf(cell.parentElement);
  const before = snapshot();
  let cancelled = false;

  // "plaintext-only" keeps pasted markup out; older browsers fall back to rich editing.
  try {
    cell.contentEditable = "plaintext-only";
  } catch {
    cell.contentEditable = "true";
  }
  cell.focus();
  getSelection()?.selectAllChildren(cell);

  cell.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.preventDefault();
    cancelled = event.key === "Escape";
    cell.blur();
  });
  cell.addEventListener("blur", () => {
    if (!cancelled) object.cells[row][column] = cell.innerText.replace(/\s*\n\s*/g, " ").trim();
    pushHistory(before);
    notify({ objects: true });
  }, { once: true });
}
