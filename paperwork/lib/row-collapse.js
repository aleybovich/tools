/**
 * Remove a horizontal band from a rendered page by shifting the pixels below
 * it upward. Used for both the live editor preview and the export background.
 *
 * `collapse` is `{ x, w, cutTop, cutBottom, tableBottom }` in editor pixels;
 * `scale` converts editor pixels to canvas pixels.
 */
export function applyRowCollapse(
  context,
  collapse,
  scale,
  createCanvas = () => document.createElement("canvas"),
) {
  const sourceX = Math.max(0, Math.round(collapse.x * scale));
  const sourceY = Math.max(0, Math.round(collapse.cutBottom * scale));
  const destinationY = Math.max(0, Math.round(collapse.cutTop * scale));
  const width = Math.min(context.canvas.width - sourceX, Math.round(collapse.w * scale));
  const sourceHeight = Math.min(context.canvas.height - sourceY, Math.round((collapse.tableBottom - collapse.cutBottom) * scale));
  const clearHeight = Math.min(context.canvas.height - destinationY, Math.round((collapse.tableBottom - collapse.cutTop) * scale));
  if (width <= 0 || sourceHeight <= 0 || clearHeight <= 0) return;
  const buffer = createCanvas();
  buffer.width = width;
  buffer.height = sourceHeight;
  buffer.getContext("2d").drawImage(context.canvas, sourceX, sourceY, width, sourceHeight, 0, 0, width, sourceHeight);
  context.fillStyle = "#ffffff";
  context.fillRect(sourceX, destinationY, width, clearHeight);
  context.drawImage(buffer, 0, 0, width, sourceHeight, sourceX, destinationY, width, sourceHeight);
}
