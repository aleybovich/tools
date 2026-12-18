/** DOM helpers. */

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

export function escapeHtml(value) {
  return String(value).replace(/[&<>]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[character]);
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
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(file);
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
