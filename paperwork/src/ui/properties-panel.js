/**
 * The properties sidebar for the selected object.
 *
 * Fields apply as soon as they are changed (Enter, Tab, or leaving the
 * field), each as one undo step. While the same object stays selected the
 * panel is updated in place rather than rebuilt, so focus is never lost
 * mid-edit.
 */

import { clamp } from "../../lib/geometry.js";
import {
  applyStyleString,
  deleteObject,
  editTable,
  removeDetectedRow,
  setObjectFont,
  updateObject,
} from "../commands.js";
import {
  FONT_SIZE_MAX,
  FONT_SIZE_MAX_PT,
  FONT_SIZE_MIN,
  FONT_SIZE_MIN_PT,
  NEW_TEXT_COLOR,
  RENDER_SCALE,
  TEXT_ALIGNMENTS,
} from "../constants.js";
import { currentFontId, fontSource, missingFontCharacters, STANDARD_FONTS } from "../document-fonts.js";
import { describeObject, isImportedObject, isTextObject, usesMatchedStyle } from "../object-types.js";
import { selectedObject, state } from "../state.js";
import { getDetectedTableGeometry } from "../table-rows.js";
import { textStyleDescriptor } from "../text-style.js";
import { $, el } from "../utils/dom.js";
import { chooseImage } from "./insert.js";
import { toast } from "./toast.js";

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

const toPoints = (pixels) => pixels / RENDER_SCALE;
const toPixels = (points) => points * RENDER_SCALE;
const formatNumber = (value, digits) => String(Number(value.toFixed(digits)));

/** Parse a number field; blank or malformed input yields null. */
function parseNumber(raw) {
  const text = String(raw).trim();
  if (!text) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

/** A length stored in editor pixels and edited in PDF points. */
function lengthField(key, label) {
  return {
    key,
    label,
    control: { type: "number", step: "0.1" },
    read: (object) => formatNumber(toPoints(object[key]), 1),
    write: (object, raw) => {
      const points = parseNumber(raw);
      if (points === null) return false;
      object[key] = toPixels(points);
      return true;
    },
  };
}

const colorField = (label) => ({
  key: "color",
  label,
  control: { type: "color" },
  read: (object) => (HEX_COLOR.test(object.color) ? object.color : NEW_TEXT_COLOR),
  write: (object, raw) => {
    if (!HEX_COLOR.test(raw)) return false;
    object.color = raw.toLowerCase();
    return true;
  },
});

/**
 * Field definitions: `read` formats the object's value for the control and
 * `write` parses the control's value onto the object, returning false to
 * reject it.
 */
const FIELDS = {
  x: lengthField("x", "X (pt)"),
  y: lengthField("y", "Y (pt)"),
  w: lengthField("w", "Width"),
  h: lengthField("h", "Height"),
  text: {
    key: "text",
    label: "Text",
    control: { tag: "textarea", rows: "4" },
    read: (object) => object.text,
    write: (object, raw) => {
      object.text = raw;
      return true;
    },
  },
  fontSize: {
    key: "fontSize",
    label: "Size (pt)",
    control: { type: "number", min: String(FONT_SIZE_MIN_PT), max: String(FONT_SIZE_MAX_PT), step: "0.5" },
    read: (object) => formatNumber(toPoints(object.fontSize), 2),
    write: (object, raw) => {
      const points = parseNumber(raw);
      if (points === null) return false;
      const fontSize = clamp(toPixels(points), FONT_SIZE_MIN, FONT_SIZE_MAX);
      // Detected text stores its baseline and line pitch in pixels; keep them in proportion.
      const ratio = object.fontSize > 0 ? fontSize / object.fontSize : 1;
      if (Number.isFinite(object.baselineOffset)) object.baselineOffset *= ratio;
      if (Number.isFinite(object.lineHeight)) object.lineHeight *= ratio;
      object.fontSize = fontSize;
      return true;
    },
  },
  textColor: colorField("Color"),
  coverColor: colorField("Cover color"),
  opacity: {
    key: "opacity",
    label: "Opacity %",
    control: { type: "number", min: "10", max: "100", step: "1" },
    read: (object) => String(Math.round((object.textOpacity ?? 1) * 100)),
    write: (object, raw) => {
      const percent = parseNumber(raw);
      if (percent === null) return false;
      object.textOpacity = clamp(percent / 100, 0.1, 1);
      return true;
    },
  },
  align: {
    key: "align",
    label: "Alignment",
    control: { tag: "select", options: TEXT_ALIGNMENTS },
    read: (object) => (TEXT_ALIGNMENTS.includes(object.align) ? object.align : "left"),
    write: (object, raw) => {
      if (!TEXT_ALIGNMENTS.includes(raw)) return false;
      object.align = raw;
      return true;
    },
  },
};

/** What the panel currently shows, so an unchanged selection can be refreshed in place. */
let rendered = { signature: null, bindings: [] };

function bind(node, read, property = "value") {
  rendered.bindings.push({ node, read, property });
  return node;
}

function refreshBindings(object) {
  for (const { node, read, property } of rendered.bindings) {
    // Never overwrite what the user is typing.
    if (node === document.activeElement && property === "value") continue;
    const value = read(object);
    if (node[property] !== value) node[property] = value;
  }
}

function createControl(field) {
  const { tag = "input", options, ...attributes } = field.control;
  const children = options ? options.map((option) => el("option", { value: option }, option)) : [];
  return el(tag, attributes, children);
}

function createField(field, object) {
  const control = bind(createControl(field), field.read);
  control.value = field.read(object);
  control.addEventListener("change", () => {
    const target = selectedObject();
    if (!target) return;
    updateObject(target, () => field.write(target, control.value));
    // Show the value as stored (clamped, rounded), also when it was rejected.
    control.value = field.read(selectedObject() ?? target);
  });
  return el("div", { className: "field" }, el("label", {}, field.label, control));
}

const fontIdOf = (object) => currentFontId(object, state.fonts);

/** A font that is neither in the open PDF nor standard, e.g. from a style pasted out of another document. */
function foreignFontId(object) {
  const id = fontIdOf(object);
  const known = state.fonts.some((font) => font.id === id) || STANDARD_FONTS.some((font) => font.id === id);
  return known ? null : id;
}

/** Font picker: the fonts found in the open PDF, most used first, then the standard ones. */
function createFontField(object) {
  const option = (font) => el("option", { value: font.id }, font.label);
  const groups = [];
  const foreign = foreignFontId(object);
  if (foreign) groups.push(el("option", { value: foreign }, object.fontDisplayName || foreign));
  if (state.fonts.length) groups.push(el("optgroup", { label: "In this PDF" }, state.fonts.map(option)));
  groups.push(el("optgroup", { label: "Standard" }, STANDARD_FONTS.map(option)));

  const select = bind(el("select", {}, groups), fontIdOf);
  select.value = fontIdOf(object);
  select.addEventListener("change", () => {
    const target = selectedObject();
    if (target) setObjectFont(target, select.value);
  });
  return el("div", { className: "field" }, el("label", {}, "Font", select));
}

/** Most letters to spell out in the missing-glyphs note. */
const MAX_LISTED_CHARACTERS = 12;

function missingGlyphsMessage(object) {
  const missing = missingFontCharacters(object, state.fontGlyphs);
  if (!missing.length) return "";
  const listed = missing.slice(0, MAX_LISTED_CHARACTERS).join(" ");
  const more = missing.length > MAX_LISTED_CHARACTERS ? " ..." : "";
  if (fontSource(object, state.fontGlyphs) === "standard") {
    return `Helvetica, Times, and Courier have no ${listed}${more}. On export, this text is drawn with a similar `
      + "font installed on your computer if there is one (Chrome or Edge), otherwise with a bundled font.";
  }
  return `This PDF's copy of the font has no ${listed}${more}. On export, this text is drawn with the font `
    + "installed on your computer if there is one (Chrome or Edge), otherwise with a similar font.";
}

/** Warning shown under the font picker while the text needs letters its PDF font lacks. */
function createMissingGlyphsNote(object) {
  const node = el("p", { className: "helper warning" }, missingGlyphsMessage(object));
  node.hidden = !node.textContent;
  bind(node, missingGlyphsMessage, "textContent");
  bind(node, (target) => !missingGlyphsMessage(target), "hidden");
  return node;
}

function button(label, onClick, { className = "btn", wide = false } = {}) {
  const node = el("button", { type: "button", className: wide ? `${className} wide` : className }, label);
  node.addEventListener("click", onClick);
  return node;
}

const helper = (text) => el("p", { className: "helper" }, text);
const note = (text) => el("div", { className: "secure-note" }, text);

/** Run a command against whatever is selected when the button is pressed. */
function withSelection(action) {
  return () => {
    const object = selectedObject();
    if (object) action(object);
  };
}

async function copyTextStyle(styleInput) {
  try {
    await navigator.clipboard.writeText(styleInput.value);
  } catch {
    // Clipboard API unavailable (e.g. non-secure context): fall back to a manual selection copy.
    styleInput.focus();
    styleInput.select();
    document.execCommand("copy");
  }
  toast("Text style copied");
}

function matchedFontSummary(object) {
  const font = object.fontDisplayName || object.fontFamily || "embedded font";
  const weight = object.fontWeight >= 700 ? "bold" : "regular";
  return `Matched from PDF: ${font}, ${weight}, ${object.color || NEW_TEXT_COLOR}. `
    + "Ink opacity is calibrated from the original rendered pixels.";
}

function textSection(object) {
  const showsOpacity = usesMatchedStyle(object);
  const styleInput = bind(
    el("textarea", { rows: "5", spellcheck: false, "aria-label": "Reusable text style" }),
    textStyleDescriptor,
  );
  styleInput.value = textStyleDescriptor(object);

  const applyStyle = withSelection((target) => {
    try {
      applyStyleString(target, styleInput.value);
      toast("Text style applied");
    } catch {
      toast("That text style string is not valid");
    }
  });

  const nodes = [
    createField(FIELDS.text, object),
    createFontField(object),
    createMissingGlyphsNote(object),
    el(
      "div",
      { className: `property-grid text-control-grid${showsOpacity ? " has-opacity" : ""}` },
      createField(FIELDS.fontSize, object),
      createField(FIELDS.textColor, object),
      showsOpacity && createField(FIELDS.opacity, object),
    ),
    createField(FIELDS.align, object),
    el("div", { className: "field" }, el("label", {}, "Reusable text style", styleInput)),
    el(
      "div",
      { className: "text-style-actions" },
      button("Copy style", () => copyTextStyle(styleInput)),
      button("Apply style", applyStyle),
    ),
    helper(
      "Copy this string from existing PDF text, paste it into another text box, then apply it. "
      + "It includes the font, size, color, alignment, width scaling, baseline, and ink opacity.",
    ),
  ];
  if (object.type === "pdfText") {
    nodes.push(bind(helper(matchedFontSummary(object)), matchedFontSummary, "textContent"));
  } else if (object.matchedTextStyle) {
    nodes.push(helper(
      "Set in a font of the PDF. The font is reused exactly for every letter the PDF already contains in it.",
    ));
  }
  return nodes;
}

function tableSection() {
  const tableButton = (label, action) => button(label, withSelection((target) => editTable(target, action)));
  return [
    el(
      "div",
      { className: "table-actions" },
      tableButton("+ Row", "add-row"),
      tableButton("+ Column", "add-col"),
      tableButton("− Row", "remove-row"),
      tableButton("− Column", "remove-col"),
    ),
    helper("Double-click a cell to edit it."),
  ];
}

function detectedRowSection() {
  const remove = withSelection((target) => {
    if (removeDetectedRow(target)) toast("Row removed and rows below shifted upward");
    else toast("A complete table row and its boundaries were not detected");
  });
  return [
    button("Remove detected table row", remove, { className: "btn danger", wide: true }),
    helper(
      "Removes the complete row band, including its upper separator, and shifts every detected "
      + "row and total below it upward.",
    ),
  ];
}

function onDelete(object) {
  const imported = isImportedObject(object);
  deleteObject(object);
  toast(imported ? "Element removed - Undo restores it" : "Object deleted");
}

function buildObjectPanel(object, hasDetectedRow) {
  const nodes = [
    el("div", { className: "group-label panel-title" }, describeObject(object)),
    el(
      "div",
      { className: "property-grid geometry-grid", title: "Position and size in points, from the top-left of the page" },
      ["x", "y", "w", "h"].map((key) => createField(FIELDS[key], object)),
    ),
  ];

  if (object.flattenedRegion) {
    nodes.push(note(
      "This PDF page is a flattened image. This visual region can be moved, resized, or removed, "
      + "but its text cannot be recovered without OCR.",
    ));
  }
  if (object.invisible) {
    nodes.push(note(
      "This text is an invisible layer, typically OCR results over a scanned page. "
      + "It stays invisible in the export unless you edit it.",
    ));
  }
  if (isTextObject(object)) nodes.push(...textSection(object));
  if (object.type === "whiteout") nodes.push(createField(FIELDS.coverColor, object));
  if (object.type === "pdfImage") {
    nodes.push(button("Replace image", withSelection((target) => chooseImage(target.id)), { wide: true }));
  }
  if (object.type === "pdfGraphic") {
    nodes.push(helper(
      "This is a painted vector region. You can move, resize, or remove it; its internal PDF path is not semantic.",
    ));
  }
  if (hasDetectedRow) nodes.push(...detectedRowSection());
  if (object.type === "table") nodes.push(...tableSection());

  nodes.push(button(
    isImportedObject(object) ? "Remove from PDF" : "Delete object",
    withSelection(onDelete),
    { className: "btn danger delete", wide: true },
  ));
  return nodes;
}

function buildEmptyPanel() {
  if (!state.pdfDoc) return ["Select an object to edit its properties."];
  return [
    el("strong", {}, "Inspect PDF elements"),
    el("p", {}, "Hover and click text, images, table borders, lines, or vector shapes."),
    note("Export rebuilds visible text as genuine PDF text and omits deleted source glyphs."),
  ];
}

/** Everything that decides which controls exist; values are refreshed separately. */
function panelSignature(object, hasDetectedRow) {
  if (!object) return state.pdfDoc ? "empty:document" : "empty";
  return [
    object.id,
    object.type,
    Boolean(object.flattenedRegion),
    Boolean(object.invisible),
    Boolean(object.matchedTextStyle),
    hasDetectedRow,
    isTextObject(object) ? foreignFontId(object) ?? "" : "",
    state.fonts.length,
  ].join("|");
}

/** Show the selected object's properties, rebuilding the controls only when they differ. */
export function renderProperties() {
  const panel = $("#properties");
  const object = selectedObject();
  const hasDetectedRow = Boolean(object && getDetectedTableGeometry(object));
  const signature = panelSignature(object, hasDetectedRow);

  if (signature === rendered.signature) {
    if (object) refreshBindings(object);
    return;
  }
  rendered = { signature, bindings: [] };
  panel.className = object ? "panel" : "panel-empty";
  panel.replaceChildren(...(object ? buildObjectPanel(object, hasDetectedRow) : buildEmptyPanel()));
}
