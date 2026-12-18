/** DOM helpers. */

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/** Properties assigned directly on the element; everything else becomes an attribute. */
const ELEMENT_PROPERTIES = new Set(["className", "textContent", "value", "disabled", "hidden", "selected", "spellcheck"]);

/**
 * Create an element. `props` are attributes (or one of a few DOM properties),
 * `dataset` entries become data-* attributes, and children may be nodes or
 * strings (strings are inserted as text, never parsed as HTML).
 */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "dataset") Object.assign(node.dataset, value);
    else if (ELEMENT_PROPERTIES.has(key)) node[key] = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

/** Trigger a browser download for a Blob. */
export function downloadBlob(blob, name) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** Decode an image URL. Rejects when the browser cannot decode it. */
export function loadImage(source) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The image could not be decoded"));
    image.src = source;
  });
}

/** Copy a region of a canvas into a PNG data URL. */
export function cropCanvasToDataUrl(canvas, x, y, width, height) {
  const crop = document.createElement("canvas");
  crop.width = Math.max(1, Math.ceil(width));
  crop.height = Math.max(1, Math.ceil(height));
  crop.getContext("2d").drawImage(canvas, x, y, width, height, 0, 0, crop.width, crop.height);
  return crop.toDataURL("image/png");
}
