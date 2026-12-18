/** Constructors for the objects a user can add to a page. */

import { NEW_TEXT_COLOR, RENDER_SCALE } from "./constants.js";
import { uid } from "./utils/id.js";

const TABLE_ROW_HEIGHT = 34;
const TABLE_WIDTH = 420;
/** Largest box a newly added image is fitted into. */
const IMAGE_MAX_WIDTH = 220;
const IMAGE_MAX_HEIGHT = 150;

/** New text is 12pt with room for two lines. */
const NEW_TEXT_FONT_SIZE = 12 * RENDER_SCALE;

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
    fontSize: NEW_TEXT_FONT_SIZE,
    color: NEW_TEXT_COLOR,
    fontFamily: "Helvetica",
    align: "left",
  };
}

export function createWhiteoutObject(page, { x, y }) {
  return { id: uid(), type: "whiteout", page, x, y, w: 160, h: 35, color: "#ffffff" };
}

/** An added image, sized to keep the aspect ratio of its `naturalWidth` x `naturalHeight` pixels. */
export function createImageObject(page, { x, y }, { src, name, naturalWidth, naturalHeight }) {
  const ratio = Math.min(IMAGE_MAX_WIDTH / naturalWidth, IMAGE_MAX_HEIGHT / naturalHeight);
  return {
    id: uid(),
    type: "image",
    page,
    x,
    y,
    w: Math.max(1, naturalWidth * ratio),
    h: Math.max(1, naturalHeight * ratio),
    src,
    name,
  };
}

export function createTableObject(page, { x, y }, rows, columns) {
  return {
    id: uid(),
    type: "table",
    page,
    x,
    y,
    w: TABLE_WIDTH,
    h: rows * TABLE_ROW_HEIGHT,
    cells: Array.from({ length: rows }, () => Array(columns).fill("")),
  };
}
