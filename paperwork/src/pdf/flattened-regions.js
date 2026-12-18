/** Region detection for pages that are a single flattened image (scans). */

import { clamp } from "../../lib/geometry.js";
import { MAX_FLATTENED_REGIONS_PER_PAGE } from "../constants.js";
import { cropCanvasToDataUrl } from "../utils/dom.js";
import { uid } from "../utils/id.js";

/** Median colour of the pixels along the canvas border. */
function canvasBackground(data, width, height) {
  const samples = [];
  const push = (x, y) => {
    const index = (y * width + x) * 4;
    if (data[index + 3] < 128) return;
    samples.push([data[index], data[index + 1], data[index + 2]]);
  };
  const steps = 40;
  for (let step = 0; step <= steps; step += 1) {
    const x = Math.min(width - 1, Math.round((width - 1) * step / steps));
    const y = Math.min(height - 1, Math.round((height - 1) * step / steps));
    push(x, 0);
    push(x, height - 1);
    push(0, y);
    push(width - 1, y);
  }
  if (!samples.length) return [255, 255, 255];
  return [0, 1, 2].map((channel) => {
    const values = samples.map((sample) => sample[channel]).sort((first, second) => first - second);
    return values[Math.floor(values.length / 2)];
  });
}

function pixelDifference(pixels, pixel, background) {
  if (pixels[pixel + 3] < 128) return 0;
  const red = pixels[pixel] - background[0];
  const green = pixels[pixel + 1] - background[1];
  const blue = pixels[pixel + 2] - background[2];
  return Math.hypot(red, green, blue);
}

/**
 * Mark faint, thin horizontal runs (light table rules) as ink so they survive
 * the main contrast threshold.
 */
function addLowContrastHorizontalRules(raw, pixels, background, width, height) {
  const minimumLength = Math.max(24, Math.round(width * 0.04));
  const runsByRow = Array.from({ length: height }, () => []);

  for (let y = 0; y < height; y += 1) {
    let start = -1;
    for (let x = 0; x <= width; x += 1) {
      const differs = x < width && pixelDifference(pixels, (y * width + x) * 4, background) > 2.5;
      if (differs && start < 0) start = x;
      if (differs || start < 0) continue;
      if (x - start >= minimumLength) runsByRow[y].push({ start, end: x });
      start = -1;
    }
  }

  for (let firstRow = 0; firstRow < height;) {
    if (!runsByRow[firstRow].length) {
      firstRow += 1;
      continue;
    }
    let lastRow = firstRow;
    while (lastRow + 1 < height && runsByRow[lastRow + 1].length) lastRow += 1;
    if (lastRow - firstRow + 1 <= 4) {
      for (let y = firstRow; y <= lastRow; y += 1) {
        runsByRow[y].forEach(({ start, end }) => {
          raw.fill(1, y * width + start, y * width + end);
        });
      }
    }
    firstRow = lastRow + 1;
  }
}

/** Join regions on the same line that are close enough to be one word run. */
function mergeNearbyTextRegions(regions, pageWidth) {
  const merged = [];
  const ordered = [...regions].sort((first, second) => (
    first.y - second.y || first.x - second.x
  ));

  for (const region of ordered) {
    if (region.isRule || region.h <= 4) {
      merged.push({ ...region });
      continue;
    }
    let best = null;
    let bestGap = Infinity;
    for (const candidate of merged) {
      if (candidate.isRule || candidate.h <= 4) continue;
      const heightRatio = Math.min(candidate.h, region.h) / Math.max(candidate.h, region.h);
      if (heightRatio < 0.65) continue;
      const overlap = Math.max(0, Math.min(candidate.y + candidate.h, region.y + region.h) - Math.max(candidate.y, region.y));
      if (overlap < Math.min(candidate.h, region.h) * 0.7) continue;
      const gap = region.x - (candidate.x + candidate.w);
      const maximumGap = clamp(Math.round(Math.max(candidate.h, region.h) * 0.4), 3, 8);
      if (gap < 0 || gap > maximumGap || gap >= bestGap) continue;
      if (region.x + region.w - candidate.x > pageWidth * 0.6) continue;
      best = candidate;
      bestGap = gap;
    }
    if (!best) {
      merged.push({ ...region });
      continue;
    }
    const right = Math.max(best.x + best.w, region.x + region.w);
    const bottom = Math.max(best.y + best.h, region.y + region.h);
    best.x = Math.min(best.x, region.x);
    best.y = Math.min(best.y, region.y);
    best.w = right - best.x;
    best.h = bottom - best.y;
    best.ink += region.ink;
  }
  return merged;
}

/**
 * Segment a rasterised page into selectable regions by thresholding against
 * the background colour, dilating slightly, and flood-filling connected ink.
 * Returns the regions as `pdfGraphic` objects flagged `flattenedRegion`.
 */
export function extractFlattenedRegions(canvas, pageIndex) {
  const { width, height } = canvas;
  const pixels = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, width, height).data;
  const background = canvasBackground(pixels, width, height);
  const raw = new Uint8Array(width * height);

  for (let index = 0; index < raw.length; index += 1) {
    const pixel = index * 4;
    if (pixels[pixel + 3] < 128) continue;
    if (pixelDifference(pixels, pixel, background) > 18) raw[index] = 1;
  }
  addLowContrastHorizontalRules(raw, pixels, background, width, height);

  const horizontal = new Uint8Array(raw.length);
  const joined = new Uint8Array(raw.length);
  for (let y = 0; y < height; y += 1) {
    let activeUntil = -1;
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (raw[index]) activeUntil = x + 2;
      if (x <= activeUntil) horizontal[index] = 1;
    }
    activeUntil = width;
    for (let x = width - 1; x >= 0; x -= 1) {
      const index = y * width + x;
      if (raw[index]) activeUntil = x - 2;
      if (x >= activeUntil) horizontal[index] = 1;
    }
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (!horizontal[index]) continue;
      joined[index] = 1;
      if (y > 0) joined[index - width] = 1;
      if (y + 1 < height) joined[index + width] = 1;
    }
  }

  const visited = new Uint8Array(raw.length);
  const queue = new Int32Array(raw.length);
  const regions = [];
  for (let seed = 0; seed < joined.length; seed += 1) {
    if (!joined[seed] || visited[seed]) continue;
    let head = 0;
    let tail = 0;
    let ink = 0;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    queue[tail++] = seed;
    visited[seed] = 1;
    while (head < tail) {
      const index = queue[head++];
      const x = index % width;
      const y = Math.floor(index / width);
      if (raw[index]) {
        ink += 1;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
      if (x > 0 && joined[index - 1] && !visited[index - 1]) {
        visited[index - 1] = 1;
        queue[tail++] = index - 1;
      }
      if (x + 1 < width && joined[index + 1] && !visited[index + 1]) {
        visited[index + 1] = 1;
        queue[tail++] = index + 1;
      }
      if (y > 0 && joined[index - width] && !visited[index - width]) {
        visited[index - width] = 1;
        queue[tail++] = index - width;
      }
      if (y + 1 < height && joined[index + width] && !visited[index + width]) {
        visited[index + width] = 1;
        queue[tail++] = index + width;
      }
    }
    if (ink < 3 || maxX < minX || maxY < minY) continue;
    const regionWidth = maxX - minX + 1;
    const regionHeight = maxY - minY + 1;
    const isRule = (regionWidth >= 10 && regionHeight <= 3) || (regionHeight >= 10 && regionWidth <= 3);
    if (!isRule && (regionWidth < 2 || regionHeight < 2)) continue;
    if (regionWidth * regionHeight > width * height * 0.8) continue;
    regions.push({ x: minX, y: minY, w: regionWidth, h: regionHeight, ink, isRule });
  }

  // Keep the regions with the most ink when a page has too many, then restore reading order.
  const kept = mergeNearbyTextRegions(regions, width)
    .sort((first, second) => second.ink - first.ink)
    .slice(0, MAX_FLATTENED_REGIONS_PER_PAGE)
    .sort((first, second) => first.y - second.y || first.x - second.x);

  return kept.map((region) => {
    const padding = 2;
    const x = Math.max(0, region.x - padding);
    const y = Math.max(0, region.y - padding);
    const w = Math.min(width - x, region.w + padding * 2);
    const h = Math.min(height - y, region.h + padding * 2);
    return {
      id: uid(),
      type: "pdfGraphic",
      page: pageIndex,
      x,
      y,
      w,
      h,
      src: cropCanvasToDataUrl(canvas, x, y, w, h),
      modified: false,
      sourceX: x,
      sourceY: y,
      sourceW: w,
      sourceH: h,
      flattenedRegion: true,
    };
  });
}
