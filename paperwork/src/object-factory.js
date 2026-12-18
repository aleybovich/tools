/** Constructors for the objects a user can add to a page. */

import { NEW_TEXT_COLOR } from "./constants.js";
import { uid } from "./utils/id.js";

/** Where objects that are not placed by clicking (images, tables) first appear. */
const DEFAULT_INSERT_POSITION = { x: 55, y: 55 };
const TABLE_ROW_HEIGHT = 34;

export function createTextObject(page, { x, y }) {
  return {
    id: uid(),
    type: "text",
    page,
    x,
    y,
    w: 180,
    h: 42,
    text: "Type here",
    fontSize: 16,
    color: NEW_TEXT_COLOR,
    fontFamily: "Helvetica",
    align: "left",
  };
}

export function createWhiteoutObject(page, { x, y }) {
  return { id: uid(), type: "whiteout", page, x, y, w: 160, h: 35, color: "#ffffff" };
}

export function createImageObject(page, src, name) {
  return { id: uid(), type: "image", page, ...DEFAULT_INSERT_POSITION, w: 220, h: 150, src, name };
}

export function createTableObject(page, rows, columns) {
  return {
    id: uid(),
    type: "table",
    page,
    ...DEFAULT_INSERT_POSITION,
    w: 420,
    h: rows * TABLE_ROW_HEIGHT,
    cells: Array.from({ length: rows }, () => Array(columns).fill("")),
  };
}
