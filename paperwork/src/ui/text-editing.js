/** Inline editing of text boxes, PDF text, and table cells directly on the page. */

import { isMultilineTextObject } from "../../lib/text-layout.js";
import { pushHistory, restoreSnapshot, snapshot } from "../history.js";
import { findObject, notify, select, state } from "../state.js";
import { objectElement, setElementBox } from "./renderer.js";
import { fitPdfTextBox, refreshPdfTextPreview } from "./text-preview.js";
import { toast } from "./toast.js";

/**
 * Wire the commit/cancel lifecycle shared by the inline editors: blur commits,
 * Escape cancels (restoring `before`), and `isCommitKey` decides which Enter
 * presses commit instead of inserting a line break.
 */
function bindEditorLifecycle(editor, object, before, isCommitKey) {
  let cancelled = false;
  let finished = false;

  editor.addEventListener("pointerdown", (event) => event.stopPropagation());
  editor.addEventListener("blur", () => {
    if (finished) return;
    finished = true;
    if (cancelled) {
      restoreSnapshot(before);
      return;
    }
    object.text = editor.value.trimEnd();
    pushHistory(before);
    notify({ objects: true });
    toast("Text change applied");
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
    // Keep editing keys away from the document-level shortcuts.
    event.stopPropagation();
  });
}

/** Edit a text box that was added in the editor. Enter commits, Shift+Enter breaks the line. */
function startAddedTextEdit(object, before) {
  select(object.id);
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

  editor.addEventListener("input", () => {
    object.text = editor.value;
  });
  bindEditorLifecycle(editor, object, before, (event) => !event.shiftKey);

  requestAnimationFrame(() => {
    editor.focus({ preventScroll: true });
    editor.select();
  });
}

/**
 * Edit text detected in the PDF. Single-line runs are typed into a
 * transparent textarea while a canvas preview shows the result in the PDF's
 * own font; paragraphs are edited in a regular wrapping textarea
 * (Ctrl/Cmd+Enter commits).
 */
function startPdfTextEdit(object, before) {
  const multiline = isMultilineTextObject(object);
  object.modified = true;
  fitPdfTextBox(object);
  state.selected = object.id;
  notify({ objects: true, selection: true });
  const element = objectElement(object.id);
  if (!element) return;

  element.classList.add("editing", "modified");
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

  const syncFromEditor = () => {
    if (multiline) {
      // The textarea is the sole renderer while editing. Do not rewrite its
      // value here: doing so resets the browser's live selection/caret state.
      object.text = editor.value;
      return;
    }
    object.text = editor.value.replace(/[\r\n]+/g, " ");
    if (editor.value !== object.text) editor.value = object.text;
    fitPdfTextBox(object);
    setElementBox(element, object);
    refreshPdfTextPreview(element, object, editor);
  };

  editor.addEventListener("input", syncFromEditor);
  bindEditorLifecycle(editor, object, before, (event) => !multiline || event.ctrlKey || event.metaKey);

  syncFromEditor();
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

/** Make one cell of an added table editable until it loses focus. */
export function makeCellEditable(cell, object) {
  const column = [...cell.parentElement.children].indexOf(cell);
  const row = [...cell.parentElement.parentElement.children].indexOf(cell.parentElement);
  const before = snapshot();
  cell.contentEditable = "true";
  cell.focus();
  cell.onblur = () => {
    object.cells[row][column] = cell.innerText;
    cell.contentEditable = "false";
    pushHistory(before);
    notify({ objects: true });
  };
}
