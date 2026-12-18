/** Detection of embedded images and vector graphics painted on a page. */

import { clamp } from "../../lib/geometry.js";
import { MAX_VECTOR_ELEMENTS_PER_PAGE } from "../constants.js";
import { cropCanvasToDataUrl } from "../utils/dom.js";
import { uid } from "../utils/id.js";
import { pdfjsLib } from "./pdfjs.js";

/** An element covering more than this share of the page is treated as the page background. */
const FULL_PAGE_AREA_RATIO = 0.88;

/**
 * Turn the page's embedded images and vector paint operations into
 * `pdfImage` / `pdfGraphic` objects, using the positions PDF.js recorded while
 * rendering. `hasFullPageImage` is true when an image covers (nearly) the
 * whole page, i.e. the page is probably a scan.
 */
export async function extractPaintedElements(page, canvas, pageIndex) {
  const objects = [];
  const seen = new Set();
  let hasFullPageImage = false;

  const add = (type, x, y, width, height) => {
    if (!Number.isFinite(x + y + width + height) || width < 0.5 || height < 0.5) return;
    if (width * height > canvas.width * canvas.height * FULL_PAGE_AREA_RATIO) {
      if (type === "pdfImage") hasFullPageImage = true;
      return;
    }
    // Ignore anything painted entirely outside the page.
    if (x >= canvas.width || y >= canvas.height || x + width <= 0 || y + height <= 0) return;

    const sourceX = clamp(x, 0, canvas.width);
    const sourceY = clamp(y, 0, canvas.height);
    const sourceWidth = clamp(width, 1, canvas.width - sourceX);
    const sourceHeight = clamp(height, 1, canvas.height - sourceY);
    const key = [type, Math.round(sourceX), Math.round(sourceY), Math.round(sourceWidth), Math.round(sourceHeight)].join(":");
    if (seen.has(key)) return;
    seen.add(key);

    const padding = Math.max(2, Math.min(5, Math.min(sourceWidth, sourceHeight) / 2));
    const boxX = Math.max(0, sourceX - padding);
    const boxY = Math.max(0, sourceY - padding);
    const boxWidth = Math.min(canvas.width - boxX, sourceWidth + padding * 2);
    const boxHeight = Math.min(canvas.height - boxY, sourceHeight + padding * 2);
    const source = cropCanvasToDataUrl(canvas, boxX, boxY, boxWidth, boxHeight);

    objects.push({
      id: uid(),
      type,
      page: pageIndex,
      x: boxX,
      y: boxY,
      w: boxWidth,
      h: boxHeight,
      src: source,
      modified: false,
      sourceX: boxX,
      sourceY: boxY,
      sourceW: boxWidth,
      sourceH: boxHeight,
    });
  };

  const coordinates = page.imageCoordinates || [];
  for (let index = 0; index + 5 < coordinates.length; index += 6) {
    const points = [
      [coordinates[index] * canvas.width, coordinates[index + 1] * canvas.height],
      [coordinates[index + 2] * canvas.width, coordinates[index + 3] * canvas.height],
      [coordinates[index + 4] * canvas.width, coordinates[index + 5] * canvas.height],
    ];
    const fourth = [
      points[1][0] + points[2][0] - points[0][0],
      points[1][1] + points[2][1] - points[0][1],
    ];
    const all = [...points, fourth];
    const xs = all.map((point) => point[0]);
    const ys = all.map((point) => point[1]);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    add("pdfImage", x, y, Math.max(...xs) - x, Math.max(...ys) - y);
  }

  const operatorList = await page.getOperatorList();
  const boxes = page.recordedBBoxes;
  const O = pdfjsLib.OPS;
  const vectorOperations = new Set([
    O.constructPath,
    O.stroke,
    O.closeStroke,
    O.fill,
    O.eoFill,
    O.fillStroke,
    O.eoFillStroke,
    O.closeFillStroke,
    O.closeEOFillStroke,
    O.shadingFill,
  ]);

  if (!boxes) return { objects, hasFullPageImage };
  for (let index = 0; index < Math.min(boxes.length, operatorList.fnArray.length) && seen.size < MAX_VECTOR_ELEMENTS_PER_PAGE; index += 1) {
    if (!vectorOperations.has(operatorList.fnArray[index]) || boxes.isEmpty(index)) continue;
    // PDF.js records operation bounds as fractions of the page, like the image coordinates above.
    const x = boxes.minX(index) * canvas.width;
    const y = boxes.minY(index) * canvas.height;
    add("pdfGraphic", x, y, boxes.maxX(index) * canvas.width - x, boxes.maxY(index) * canvas.height - y);
  }
  return { objects, hasFullPageImage };
}
