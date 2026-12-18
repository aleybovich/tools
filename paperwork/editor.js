import * as pdfjsLib from "./vendor/pdf.min.mjs";
import {
  buildSanitizedEditablePdf,
  collectVisibleTextObjects,
  groupTextObjectsIntoParagraphs,
  isMultilineTextObject,
  wrapTextLines,
} from "./lib/pdf-edit-core.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = "./vendor/pdf.worker.min.mjs";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const uid = () => crypto.randomUUID?.() || Math.random().toString(36).slice(2);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const TEXT_STYLE_PREFIX = "PWSTYLE1:";
const EDIT_MAP_FILE = "paperwork-edit-map.json";

const state = {
  pdfBytes: null,
  pdfDoc: null,
  pages: [],
  objects: [],
  selected: null,
  tool: "select",
  zoom: 1,
  history: [],
  future: [],
  drag: null,
  detectedTextCount: 0,
  detectedElementCount: 0,
  replaceTarget: null,
  fontFaces: {},
  embeddedEditMap: null,
  flattenedRegionCount: 0,
};

function toast(message) {
  const status = $("#status");
  status.textContent = message;
  status.classList.add("show");
  clearTimeout(status.hideTimer);
  status.hideTimer = setTimeout(() => status.classList.remove("show"), 2200);
}

function snapshot() {
  return JSON.stringify(state.objects);
}

function pushHistory(before) {
  if (before === snapshot()) return;
  state.history.push(before);
  if (state.history.length > 60) state.history.shift();
  state.future = [];
  updateHistory();
}

function restore(data) {
  state.objects = JSON.parse(data);
  state.selected = null;
  renderObjects();
  renderProperties();
  updateHistory();
}

function updateHistory() {
  $("#undoBtn").disabled = !state.history.length;
  $("#redoBtn").disabled = !state.future.length;
}

function undo() {
  if (!state.history.length) return;
  state.future.push(snapshot());
  restore(state.history.pop());
}

function redo() {
  if (!state.future.length) return;
  state.history.push(snapshot());
  restore(state.future.pop());
}

function setTool(tool) {
  state.tool = tool;
  $$(".tool[data-tool]").forEach((button) => button.classList.toggle("active", button.dataset.tool === tool));
  if (tool === "image") {
    $("#imageInput").click();
    setTool("select");
  }
  if (tool === "table") $("#tableModal").classList.add("open");
}

$$(".tool[data-tool]").forEach((button) => {
  button.onclick = () => setTool(button.dataset.tool);
});

$("#loadPdfBtn").onclick = () => $("#pdfInput").click();
$("#emptyChooseBtn").onclick = () => $("#pdfInput").click();
$("#pdfInput").onchange = (event) => event.target.files[0] && loadPdf(event.target.files[0]);

async function loadPdf(file, bytes) {
  try {
    const data = bytes || new Uint8Array(await file.arrayBuffer());
    state.pdfBytes = new Uint8Array(data);
    state.pdfDoc = await pdfjsLib.getDocument({ data: data.slice() }).promise;
    state.pages = [];
    state.objects = [];
    state.selected = null;
    state.detectedTextCount = 0;
    state.detectedElementCount = 0;
    state.fontFaces = {};
    state.embeddedEditMap = await readEmbeddedEditMap();
    state.flattenedRegionCount = 0;
    state.history = [];
    state.future = [];
    $("#docName").value = (file?.name || "Document").replace(/\.pdf$/i, "");
    $("#empty").hidden = true;
    $("#exportBtn").disabled = false;
    await renderPages();
    updateHistory();
    renderProperties();
    const rasterNote = state.flattenedRegionCount
      ? ` (${state.flattenedRegionCount} recovered from flattened page pixels)`
      : "";
    toast(`Ready - ${state.detectedElementCount} PDF elements are selectable${rasterNote}`);
  } catch (error) {
    console.error(error);
    toast("Could not open this PDF");
  }
}

async function renderPages() {
  const pages = $("#pages");
  pages.innerHTML = "";
  state.pages = [];

  for (let number = 1; number <= state.pdfDoc.numPages; number += 1) {
    const page = await state.pdfDoc.getPage(number);
    const viewport = page.getViewport({ scale: 1.35 });
    const wrap = document.createElement("div");
    const canvas = document.createElement("canvas");
    const layer = document.createElement("div");

    wrap.className = "page-wrap";
    wrap.dataset.page = number - 1;
    wrap.style.width = `${viewport.width}px`;
    wrap.style.height = `${viewport.height}px`;
    canvas.className = "pdf-canvas";
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    canvas.style.width = `${viewport.width}px`;
    canvas.style.height = `${viewport.height}px`;
    layer.className = "overlay-layer";
    wrap.append(canvas, layer);
    pages.append(wrap);

    await page.render({
      canvasContext: canvas.getContext("2d"),
      viewport,
      recordImages: true,
      recordOperations: true,
    }).promise;

    state.pages.push({
      width: viewport.width,
      height: viewport.height,
      pdfWidth: page.view[2] - page.view[0],
      pdfHeight: page.view[3] - page.view[1],
    });

    const pageIndex = number - 1;
    const hasPageImage = await extractPaintedElements(page, canvas, pageIndex);
    state.pages[pageIndex].hasFullPageImage = hasPageImage;
    await extractPageText(page, viewport, pageIndex, canvas);
    if (hasPageImage || !state.objects.some((object) => object.page === pageIndex)) {
      extractFlattenedRegions(canvas, pageIndex);
    }
    restoreEmbeddedPageObjects(pageIndex);
    inferTextAlignments(pageIndex);
    layer.addEventListener("pointerdown", onLayerDown);
  }

  applyZoom();
  renderObjects();
  $("#pageLabel").textContent = `${state.pdfDoc.numPages} page${state.pdfDoc.numPages === 1 ? "" : "s"}`;
}

async function readEmbeddedEditMap() {
  try {
    const attachments = await state.pdfDoc.getAttachments();
    const entries = attachments instanceof Map
      ? [...attachments.entries()]
      : Object.entries(attachments || {});
    const match = entries.find(([key, attachment]) => (
      key === EDIT_MAP_FILE || attachment?.filename === EDIT_MAP_FILE
    ));
    if (!match) return null;
    let content = match[1]?.content;
    if (!content && typeof state.pdfDoc.getAttachmentContent === "function") {
      content = await state.pdfDoc.getAttachmentContent(match[0]);
    }
    if (!content) return null;
    const parsed = JSON.parse(new TextDecoder().decode(content));
    if (parsed?.schema !== "paperwork-edit-map" || ![1, 2, 3].includes(parsed?.version) || !Array.isArray(parsed.objects)) {
      return null;
    }
    return parsed;
  } catch (error) {
    console.warn("Ignoring invalid embedded edit map", error);
    return null;
  }
}

function rectangleOverlap(first, second, padding = 0) {
  const left = Math.max(first.x, second.x - padding);
  const top = Math.max(first.y, second.y - padding);
  const right = Math.min(first.x + first.w, second.x + second.w + padding);
  const bottom = Math.min(first.y + first.h, second.y + second.h + padding);
  return Math.max(0, right - left) * Math.max(0, bottom - top);
}

function restoreEmbeddedPageObjects(pageIndex) {
  const page = state.pages[pageIndex];
  if (!page || !state.embeddedEditMap) return;
  const restored = state.embeddedEditMap.objects.filter((saved) => saved?.page === pageIndex).flatMap((saved) => {
    const x = Number(saved.x);
    const y = Number(saved.y);
    const w = Number(saved.w);
    const h = Number(saved.h);
    if (![x, y, w, h].every(Number.isFinite) || w < 1 || h < 1) return [];
    if (x >= page.width || y >= page.height || x + w <= 0 || y + h <= 0) return [];
    if (saved.type !== "text" || typeof saved.text !== "string" || !saved.text.trim()) return [];
    const savedText = saved.multiline && state.embeddedEditMap.version < 3
      ? saved.text.replace(/\s*[\r\n]+\s*/g, " ")
      : saved.text;
    const detected = state.objects.find((object) => (
      object.page === pageIndex
      && object.type === "pdfText"
      && !object.flattenedRegion
      && object.text === savedText
      && Math.abs(object.x - x) <= 3
      && Math.abs(object.y - y) <= 3
    ));
    if (detected) {
      detected.align = ["left", "center", "right"].includes(saved.align) ? saved.align : detected.align;
      detected.textOpacity = clamp(Number(saved.textOpacity) || detected.textOpacity || 1, 0.1, 1);
      detected.lineHeight = Number(saved.lineHeight) || detected.lineHeight;
      detected.multiline = Boolean(saved.multiline || detected.multiline);
      detected.restoredFromEditMap = true;
      return [];
    }
    const fontSize = clamp(Number(saved.fontSize) || 12, 6, 192);
    return [{
      id: uid(),
      type: "pdfText",
      page: pageIndex,
      x,
      y,
      w,
      h,
      text: savedText,
      fontSize,
      color: /^#[0-9a-f]{6}$/i.test(saved.color) ? saved.color : "#313b40",
      fontRawName: String(saved.fontRawName || saved.fontFamily || "Arial"),
      fontDisplayName: String(saved.fontDisplayName || readableFontName(saved.fontRawName || saved.fontFamily || "Arial")),
      fontFamily: String(saved.fontFamily || "Arial"),
      fontCssFamily: null,
      fontWeight: Number(saved.fontWeight) >= 600 ? 700 : 400,
      fontStyle: saved.fontStyle === "italic" ? "italic" : "normal",
      usesEmbeddedFont: false,
      baselineOffset: Number(saved.baselineOffset) || fontSize * 0.9,
      fontAscent: Number(saved.fontAscent) || 0.9,
      fontDescent: Number(saved.fontDescent) || 0.2,
      textScaleX: clamp(Number(saved.textScaleX) || 1, 0.25, 4),
      textOpacity: clamp(Number(saved.textOpacity) || 1, 0.1, 1),
      textRotation: Number(saved.textRotation) || 0,
      lineHeight: Number(saved.lineHeight) || fontSize * 1.2,
      multiline: Boolean(saved.multiline || /[\r\n]/.test(savedText)),
      align: ["left", "center", "right"].includes(saved.align) ? saved.align : "left",
      modified: false,
      sourceX: x,
      sourceY: y,
      sourceW: w,
      sourceH: h,
      restoredFromEditMap: true,
    }];
  });

  if (restored.length) {
    state.objects.push(...restored);
    state.detectedTextCount += restored.length;
    state.detectedElementCount += restored.length;
  }
  const semanticObjects = state.objects.filter((object) => (
    object.page === pageIndex
    && !object.flattenedRegion
    && ["pdfText", "pdfImage", "pdfGraphic"].includes(object.type)
  ));
  if (!semanticObjects.length) return;
  const beforeCount = state.objects.filter((object) => object.flattenedRegion).length;
  state.objects = state.objects.filter((object) => {
    if (object.page !== pageIndex || !object.flattenedRegion) return true;
    return !semanticObjects.some((semantic) => {
      const overlap = rectangleOverlap(object, semantic, 3);
      return overlap >= Math.min(object.w * object.h, semantic.w * semantic.h) * 0.3;
    });
  });
  const removedCount = beforeCount - state.objects.filter((object) => object.flattenedRegion).length;
  if (removedCount > 0) {
    state.flattenedRegionCount -= removedCount;
    state.detectedElementCount -= removedCount;
  }
}

async function extractPaintedElements(page, canvas, pageIndex) {
  const seen = new Set();
  let hasPageImage = false;

  const add = (type, x, y, width, height) => {
    if (!Number.isFinite(x + y + width + height) || width < 0.5 || height < 0.5) return;
    if (width * height > canvas.width * canvas.height * 0.88) {
      if (type === "pdfImage") hasPageImage = true;
      return;
    }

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
    const source = cropCanvas(canvas, boxX, boxY, boxWidth, boxHeight);

    state.objects.push({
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
    state.detectedElementCount += 1;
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

  if (!boxes) return hasPageImage;
  for (let index = 0; index < Math.min(boxes.length, operatorList.fnArray.length) && seen.size < 500; index += 1) {
    if (!vectorOperations.has(operatorList.fnArray[index]) || boxes.isEmpty(index)) continue;
    add("pdfGraphic", boxes.minX(index), boxes.minY(index), boxes.maxX(index) - boxes.minX(index), boxes.maxY(index) - boxes.minY(index));
  }
  return hasPageImage;
}

function cropCanvas(canvas, x, y, width, height) {
  const crop = document.createElement("canvas");
  crop.width = Math.max(1, Math.ceil(width));
  crop.height = Math.max(1, Math.ceil(height));
  crop.getContext("2d").drawImage(canvas, x, y, width, height, 0, 0, crop.width, crop.height);
  return crop.toDataURL("image/png");
}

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

function extractFlattenedRegions(canvas, pageIndex) {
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

  mergeNearbyTextRegions(regions, width).sort((first, second) => second.ink - first.ink).slice(0, 700).sort((first, second) => (
    first.y - second.y || first.x - second.x
  )).forEach((region) => {
    const padding = 2;
    const x = Math.max(0, region.x - padding);
    const y = Math.max(0, region.y - padding);
    const w = Math.min(width - x, region.w + padding * 2);
    const h = Math.min(height - y, region.h + padding * 2);
    state.objects.push({
      id: uid(),
      type: "pdfGraphic",
      page: pageIndex,
      x,
      y,
      w,
      h,
      src: cropCanvas(canvas, x, y, w, h),
      modified: false,
      sourceX: x,
      sourceY: y,
      sourceW: w,
      sourceH: h,
      flattenedRegion: true,
    });
    state.flattenedRegionCount += 1;
    state.detectedElementCount += 1;
  });
}

function cleanPdfFontName(rawName) {
  return String(rawName || "").replace(/^[A-Z]{6}\+/, "");
}

function readableFontName(rawName) {
  return cleanPdfFontName(rawName)
    .replace(/MT$/i, "")
    .replace(/[-_]+/g, " ")
    .replace(/\bRoman\b/i, "")
    .replace(/\s+/g, " ")
    .trim() || "PDF font";
}

function fallbackFontFamily(rawName, styleFamily) {
  const name = cleanPdfFontName(rawName);
  if (/arial/i.test(name)) return "Arial";
  if (/verdana/i.test(name)) return "Verdana";
  if (/helvetica/i.test(name)) return "Helvetica";
  if (/times/i.test(name)) return "Times New Roman";
  return styleFamily && styleFamily !== "sans-serif" ? styleFamily : "Arial";
}

function getFontMetadata(page, item, style) {
  let fontObject = null;
  try {
    fontObject = page.commonObjs.get(item.fontName);
  } catch {
    fontObject = null;
  }
  const rawName = fontObject?.name || item.fontName || style?.fontFamily || "Arial";
  const cssFamily = fontObject?.loadedName || item.fontName || null;
  const weight = /bold|black|heavy|demi|semi/i.test(rawName) ? 700 : 400;
  const fontStyle = /italic|oblique/i.test(rawName) ? "italic" : "normal";
  if (cssFamily) state.fontFaces[rawName] = cssFamily;
  return {
    fontRawName: rawName,
    fontDisplayName: readableFontName(rawName),
    fontFamily: fallbackFontFamily(rawName, style?.fontFamily),
    fontCssFamily: cssFamily,
    fontWeight: weight,
    fontStyle,
    usesEmbeddedFont: Boolean(fontObject?.loadedName),
  };
}

function colorDistance(first, second) {
  return Math.hypot(first[0] - second[0], first[1] - second[1], first[2] - second[2]);
}

function rgbHex(red, green, blue) {
  return `#${[red, green, blue].map((value) => clamp(Math.round(value), 0, 255).toString(16).padStart(2, "0")).join("")}`;
}

function operatorRgb(args) {
  const first = args?.[0];
  if (typeof first === "string" && /^#[0-9a-f]{6}$/i.test(first)) return first.toLowerCase();
  const values = Array.isArray(first) || ArrayBuffer.isView(first) ? [...first] : [...(args || [])];
  if (values.length < 3 || values.slice(0, 3).some((value) => !Number.isFinite(value))) return null;
  const multiplier = values.slice(0, 3).every((value) => value <= 1) ? 255 : 1;
  return rgbHex(values[0] * multiplier, values[1] * multiplier, values[2] * multiplier);
}

function operatorGray(args) {
  const value = Array.isArray(args?.[0]) ? args[0][0] : args?.[0];
  if (!Number.isFinite(value)) return null;
  const gray = value <= 1 ? value * 255 : value;
  return rgbHex(gray, gray, gray);
}

function operatorCmyk(args) {
  const first = args?.[0];
  const values = Array.isArray(first) || ArrayBuffer.isView(first) ? [...first] : [...(args || [])];
  if (values.length < 4 || values.slice(0, 4).some((value) => !Number.isFinite(value))) return null;
  const [cyan, magenta, yellow, black] = values.slice(0, 4).map((value) => value > 1 ? value / 255 : value);
  return rgbHex(
    255 * (1 - cyan) * (1 - black),
    255 * (1 - magenta) * (1 - black),
    255 * (1 - yellow) * (1 - black),
  );
}

async function getTextPaintStyles(page, items) {
  const operatorList = await page.getOperatorList();
  const operations = pdfjsLib.OPS;
  const characters = [];
  let fillColor = "#000000";

  for (let index = 0; index < operatorList.fnArray.length; index += 1) {
    const operation = operatorList.fnArray[index];
    const args = operatorList.argsArray[index];
    if (operation === operations.setFillRGBColor) fillColor = operatorRgb(args) || fillColor;
    if (operation === operations.setFillGray) fillColor = operatorGray(args) || fillColor;
    if (operation === operations.setFillCMYKColor) fillColor = operatorCmyk(args) || fillColor;
    if (operation !== operations.showText) continue;
    const text = (args?.[0] || []).map((glyph) => (
      typeof glyph === "number" ? "" : glyph?.unicode || ""
    )).join("");
    for (let characterIndex = 0; characterIndex < text.length; characterIndex += 1) {
      characters.push({ character: text[characterIndex], color: fillColor });
    }
  }

  const stream = characters.map(({ character }) => character).join("");
  const styles = Array(items.length).fill(null);
  let cursor = 0;
  items.forEach((item, itemIndex) => {
    if (!item.str?.trim()) return;
    const start = stream.indexOf(item.str, cursor);
    if (start < 0) return;
    const counts = new Map();
    characters.slice(start, start + item.str.length).forEach(({ color }) => {
      counts.set(color, (counts.get(color) || 0) + 1);
    });
    styles[itemIndex] = {
      color: [...counts.entries()].sort((first, second) => second[1] - first[1])[0]?.[0] || null,
    };
    cursor = start + item.str.length;
  });
  return styles;
}

function sampleTextColor(canvas, x, y, width, height, fallback = "#172033") {
  const scaleX = canvas.width / Number.parseFloat(canvas.style.width || canvas.width);
  const scaleY = canvas.height / Number.parseFloat(canvas.style.height || canvas.height);
  const left = clamp(Math.floor(x * scaleX), 0, canvas.width - 1);
  const top = clamp(Math.floor(y * scaleY), 0, canvas.height - 1);
  const sampleWidth = clamp(Math.ceil(width * scaleX), 1, canvas.width - left);
  const sampleHeight = clamp(Math.ceil(height * scaleY), 1, canvas.height - top);
  const pixels = canvas.getContext("2d").getImageData(left, top, sampleWidth, sampleHeight).data;
  const edgeHistogram = new Map();
  const colors = [];

  for (let row = 0; row < sampleHeight; row += 1) {
    for (let column = 0; column < sampleWidth; column += 1) {
      const index = (row * sampleWidth + column) * 4;
      if (pixels[index + 3] < 160) continue;
      const color = [pixels[index], pixels[index + 1], pixels[index + 2]];
      colors.push(color);
      if (row === 0 || column === 0 || row === sampleHeight - 1 || column === sampleWidth - 1) {
        const key = color.map((value) => Math.round(value / 8) * 8).join(",");
        edgeHistogram.set(key, (edgeHistogram.get(key) || 0) + 1);
      }
    }
  }
  if (!colors.length) return fallback;
  const backgroundKey = [...edgeHistogram.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "255,255,255";
  const background = backgroundKey.split(",").map(Number);
  const candidates = colors
    .map((color) => ({ color, distance: colorDistance(color, background) }))
    .filter((sample) => sample.distance > 24);
  if (!candidates.length) return fallback;
  const maximum = Math.max(...candidates.map((sample) => sample.distance));
  const core = candidates.filter((sample) => sample.distance >= maximum * 0.96);
  const average = [0, 1, 2].map((channel) => core.reduce((sum, sample) => sum + sample.color[channel], 0) / core.length);
  return rgbHex(...average);
}

function imageInkStrength(data) {
  let strength = 0;
  for (let index = 0; index < data.length; index += 4) {
    if (data[index + 3] < 160) continue;
    const luminance = data[index] * 0.2126 + data[index + 1] * 0.7152 + data[index + 2] * 0.0722;
    const darkness = 255 - luminance;
    if (darkness > 2) strength += darkness;
  }
  return strength;
}

function regionInkStrength(canvas, x, y, width, height) {
  const left = clamp(Math.floor(x), 0, canvas.width - 1);
  const top = clamp(Math.floor(y), 0, canvas.height - 1);
  const sampleWidth = clamp(Math.ceil(width), 1, canvas.width - left);
  const sampleHeight = clamp(Math.ceil(height), 1, canvas.height - top);
  const data = canvas.getContext("2d").getImageData(left, top, sampleWidth, sampleHeight).data;
  return imageInkStrength(data);
}

function calibrateTextOpacity(sourceCanvas, object) {
  const width = Math.max(1, Math.ceil(object.w));
  const height = Math.max(1, Math.ceil(object.h));
  const rendered = document.createElement("canvas");
  rendered.width = width;
  rendered.height = height;
  const context = rendered.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.fillStyle = object.color || "#313b40";
  context.font = canvasFont(object, object.fontSize);
  context.textBaseline = "alphabetic";
  drawScaledText(context, object, object.text, 0, object.baselineOffset || object.fontSize * 0.9);

  const sourceInk = regionInkStrength(sourceCanvas, object.x, object.y, object.w, object.h);
  const renderedInk = imageInkStrength(context.getImageData(0, 0, width, height).data);
  if (sourceInk <= 0 || renderedInk <= 0) return 1;
  return clamp(sourceInk / renderedInk, 0.35, 1);
}

async function extractPageText(page, viewport, pageIndex, canvas) {
  const content = await page.getTextContent();
  const paintStyles = await getTextPaintStyles(page, content.items);
  const extracted = [];
  for (let itemIndex = 0; itemIndex < content.items.length; itemIndex += 1) {
    const item = content.items[itemIndex];
    if (!item.str?.trim()) continue;
    const transform = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const fontSize = Math.max(6, Math.hypot(transform[2], transform[3]));
    const style = content.styles[item.fontName] || {};
    const ascent = Number.isFinite(style.ascent) ? style.ascent : 0.9;
    const descent = Number.isFinite(style.descent) ? Math.abs(style.descent) : 0.2;
    const x = transform[4];
    const y = transform[5] - fontSize * ascent;
    const width = Math.max(4, item.width * viewport.scale);
    const height = Math.max(fontSize * (ascent + descent), 8);
    const font = getFontMetadata(page, item, style);
    const color = paintStyles[itemIndex]?.color || sampleTextColor(canvas, x, y, width, height, "#313b40");
    const naturalWidth = measurePdfText({ ...font, fontSize }, item.str);
    const textScaleX = naturalWidth > 0 ? clamp(width / naturalWidth, 0.5, 2) : 1;

    const object = {
      id: uid(),
      type: "pdfText",
      page: pageIndex,
      x,
      y,
      w: width,
      h: height,
      text: item.str,
      fontSize,
      color,
      ...font,
      baselineOffset: fontSize * ascent,
      fontAscent: ascent,
      fontDescent: descent,
      textScaleX,
      textRotation: Math.atan2(transform[1], transform[0]) * 180 / Math.PI,
      align: "left",
      modified: false,
      sourceX: x,
      sourceY: y,
      sourceW: width,
      sourceH: height,
    };
    object.textOpacity = calibrateTextOpacity(canvas, object);
    extracted.push(object);
  }
  const grouped = groupTextObjectsIntoParagraphs(extracted);
  state.objects.push(...grouped);
  state.detectedTextCount += grouped.length;
  state.detectedElementCount += grouped.length;
}

function inferTextAlignments(pageIndex) {
  const textObjects = state.objects.filter((object) => (
    object.page === pageIndex && object.type === "pdfText" && !object.deleted
  ));

  for (const object of textObjects) {
    if (object.restoredFromEditMap) continue;
    const rightEdge = object.sourceX + object.sourceW;
    const peers = textObjects.filter((candidate) => (
      Math.abs(candidate.sourceX + candidate.sourceW - rightEdge) <= 3.5
    ));
    if (peers.length < 3) continue;
    const leftEdges = peers.map((candidate) => candidate.sourceX);
    if (Math.max(...leftEdges) - Math.min(...leftEdges) >= 4) object.align = "right";
  }
}

function applyZoom() {
  $$(".page-wrap").forEach((page, index) => {
    const size = state.pages[index];
    page.style.width = `${size.width * state.zoom}px`;
    page.style.height = `${size.height * state.zoom}px`;
    page.style.transform = `scale(${state.zoom})`;
    page.style.marginBottom = `${size.height * (state.zoom - 1)}px`;
  });
  $("#zoomLabel").textContent = `${Math.round(state.zoom * 100)}%`;
}

$("#zoomIn").onclick = () => {
  state.zoom = clamp(state.zoom + 0.1, 0.4, 2);
  applyZoom();
};

$("#zoomOut").onclick = () => {
  state.zoom = clamp(state.zoom - 0.1, 0.4, 2);
  applyZoom();
};

function localPoint(event, layer) {
  const rect = layer.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) / state.zoom,
    y: (event.clientY - rect.top) / state.zoom,
  };
}

function onLayerDown(event) {
  if (event.target !== event.currentTarget) return;
  select(null);
  if (state.tool !== "text" && state.tool !== "whiteout") return;

  const point = localPoint(event, event.currentTarget);
  const page = Number(event.currentTarget.parentElement.dataset.page);
  const before = snapshot();
  const object = state.tool === "text"
    ? { id: uid(), type: "text", page, x: point.x, y: point.y, w: 180, h: 42, text: "Type here", fontSize: 16, color: "#172033", fontFamily: "Helvetica", align: "left" }
    : { id: uid(), type: "whiteout", page, x: point.x, y: point.y, w: 160, h: 35, color: "#ffffff" };

  state.objects.push(object);
  pushHistory(before);
  renderObjects();
  select(object.id);
  setTool("select");
  if (object.type === "text") startTextEdit(object.id);
}

function renderObjects() {
  const layers = $$(".overlay-layer");
  layers.forEach((layer) => { layer.innerHTML = ""; });

  layers.forEach((layer, pageIndex) => renderRowCollapsePreview(layer, pageIndex));

  for (const object of state.objects) {
    if ((!object.deleted && !object.modified) || !object.type.startsWith("pdf")) continue;
    const layer = layers[object.page];
    if (!layer) continue;
    const cover = document.createElement("div");
    cover.className = "deleted-cover";
    const horizontalPadding = object.type === "pdfText" ? 3 : 1;
    const verticalPadding = object.type === "pdfText" ? 2 : 1;
    Object.assign(cover.style, {
      left: `${object.sourceX - horizontalPadding}px`,
      top: `${object.sourceY - verticalPadding}px`,
      width: `${object.sourceW + horizontalPadding * 2}px`,
      height: `${object.sourceH + verticalPadding * 2}px`,
    });
    layer.append(cover);
  }

  for (const object of state.objects) {
    if (object.deleted || object.type === "rowCollapse") continue;
    const layer = layers[object.page];
    if (!layer) continue;
    const element = document.createElement("div");
    const multiline = (object.type === "text" || object.type === "pdfText") && isMultilineTextObject(object);
    element.className = `object ${object.type}${object.id === state.selected ? " selected" : ""}${object.modified ? " modified" : ""}${object.matchedTextStyle ? " matched-style" : ""}${multiline ? " multiline" : ""}`;
    element.dataset.id = object.id;
    element.title = object.type === "pdfText"
      ? "PDF text - click to edit or drag to move"
      : object.type === "pdfImage"
        ? "Embedded PDF image"
        : object.type === "pdfGraphic"
          ? object.flattenedRegion ? "Flattened PDF region" : "PDF vector or painted region"
          : "";
    Object.assign(element.style, {
      left: `${object.x}px`,
      top: `${object.y}px`,
      width: `${object.w}px`,
      height: `${object.h}px`,
    });

    if (object.type === "text" || object.type === "pdfText") {
      element.textContent = object.text;
      const embeddedFamily = object.fontCssFamily ? `"${object.fontCssFamily}", ` : "";
      Object.assign(element.style, {
        fontSize: `${object.fontSize}px`,
        color: object.color,
        fontFamily: `${embeddedFamily}"${object.fontFamily || "Arial"}", sans-serif`,
        fontWeight: object.usesEmbeddedFont ? "400" : String(object.fontWeight || 400),
        fontStyle: object.fontStyle || "normal",
        textAlign: object.align,
        lineHeight: multiline ? `${Number(object.lineHeight) || object.fontSize * 1.2}px` : object.type === "pdfText" ? "normal" : "1.2",
      });
      if ((object.type === "pdfText" && object.modified) || (object.type === "text" && object.matchedTextStyle)) {
        appendPdfTextPreview(element, object);
      }
    }
    if (object.type === "whiteout") element.style.background = object.color;
    if (object.type === "image" || ((object.type === "pdfImage" || object.type === "pdfGraphic") && object.modified)) {
      element.style.backgroundImage = `url(${object.src})`;
    }
    if (object.type === "table") {
      element.innerHTML = `<table><tbody>${object.cells.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
    }

    const handle = document.createElement("i");
    handle.className = "handle se";
    element.append(handle);
    element.addEventListener("pointerdown", onObjectDown);
    layer.append(element);
  }
}

function canvasFont(object, fontSize) {
  const embeddedFamily = object.fontCssFamily ? `"${object.fontCssFamily}", ` : "";
  const weight = object.usesEmbeddedFont ? 400 : object.fontWeight || 400;
  return `${object.fontStyle || "normal"} ${weight} ${fontSize}px ${embeddedFamily}"${object.fontFamily || "Arial"}", sans-serif`;
}

function styleNumber(value, fallback, digits = 3) {
  return Number((Number.isFinite(value) ? value : fallback).toFixed(digits));
}

function textStyleDescriptor(object) {
  const fontSize = Number.isFinite(object.fontSize) ? object.fontSize : 16;
  return `${TEXT_STYLE_PREFIX}${JSON.stringify({
    v: 1,
    font: object.fontRawName || object.fontDisplayName || object.fontFamily || "Helvetica",
    display: object.fontDisplayName || object.fontFamily || "Helvetica",
    family: object.fontFamily || "Helvetica",
    size: styleNumber(fontSize, 16),
    weight: Number(object.fontWeight) || 400,
    slant: object.fontStyle || "normal",
    color: object.color || "#172033",
    align: object.align || "left",
    scaleX: styleNumber(object.textScaleX, 1),
    opacity: styleNumber(object.textOpacity, 1),
    ascent: styleNumber(object.fontAscent, 0.9),
    descent: styleNumber(object.fontDescent, 0.2),
    baseline: styleNumber((object.baselineOffset || fontSize * 0.9) / fontSize, 0.9),
  })}`;
}

function parseTextStyleDescriptor(value) {
  const source = String(value || "").trim();
  const payload = source.startsWith(TEXT_STYLE_PREFIX) ? source.slice(TEXT_STYLE_PREFIX.length) : source;
  const style = JSON.parse(payload);
  if (!style || style.v !== 1 || typeof style.font !== "string") throw new Error("Unsupported text style");
  if (!/^#[0-9a-f]{6}$/i.test(style.color || "")) throw new Error("Invalid text color");
  const align = ["left", "center", "right"].includes(style.align) ? style.align : "left";
  const slant = ["normal", "italic", "oblique"].includes(style.slant) ? style.slant : "normal";
  return {
    font: style.font.slice(0, 160),
    display: String(style.display || style.font).slice(0, 160),
    family: String(style.family || "Helvetica").slice(0, 160),
    size: clamp(Number(style.size) || 16, 6, 96),
    weight: clamp(Number(style.weight) || 400, 100, 900),
    slant,
    color: style.color.toLowerCase(),
    align,
    scaleX: clamp(Number(style.scaleX) || 1, 0.5, 2),
    opacity: clamp(Number(style.opacity) || 1, 0.1, 1),
    ascent: clamp(Number(style.ascent) || 0.9, 0.3, 1.5),
    descent: clamp(Number(style.descent) || 0.2, 0, 0.8),
    baseline: clamp(Number(style.baseline) || 0.9, 0.3, 1.5),
  };
}

function applyTextStyle(object, style) {
  const embeddedFamily = state.fontFaces[style.font] || null;
  object.fontRawName = style.font;
  object.fontDisplayName = style.display;
  object.fontFamily = style.family;
  object.fontCssFamily = embeddedFamily;
  object.usesEmbeddedFont = Boolean(embeddedFamily);
  object.fontSize = style.size;
  object.fontWeight = style.weight;
  object.fontStyle = style.slant;
  object.color = style.color;
  object.align = style.align;
  object.textScaleX = style.scaleX;
  object.textOpacity = style.opacity;
  object.fontAscent = style.ascent;
  object.fontDescent = style.descent;
  object.baselineOffset = style.size * style.baseline;
  object.matchedTextStyle = true;
}

function measurePdfText(object, text, fontSize = object.fontSize) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  context.font = canvasFont(object, fontSize);
  const scaleX = Number.isFinite(object.textScaleX) ? object.textScaleX : 1;
  return Math.max(0, ...String(text).split("\n").map((line) => context.measureText(line).width * scaleX));
}

function drawScaledText(context, object, text, x, baseline) {
  const scaleX = Number.isFinite(object.textScaleX) ? object.textScaleX : 1;
  context.save();
  context.translate(x, baseline);
  context.scale(scaleX, 1);
  context.fillText(text, 0, 0);
  context.restore();
}

function fitPdfTextBox(object, text = object.text) {
  if (object.type !== "pdfText") return;
  if (isMultilineTextObject(object)) return;
  const page = state.pages[object.page];
  if (!page) return;
  const requiredWidth = Math.ceil(measurePdfText(object, text) + Math.max(4, object.fontSize * 0.18));
  const requiredHeight = Math.ceil(object.fontSize * ((object.fontAscent || 0.9) + (object.fontDescent || 0.2)) + 2);
  if (requiredWidth > object.w) {
    const oldRight = object.x + object.w;
    const oldCenter = object.x + object.w / 2;
    object.w = Math.min(requiredWidth, page.width);
    if (object.align === "right") object.x = oldRight - object.w;
    if (object.align === "center") object.x = oldCenter - object.w / 2;
    object.x = clamp(object.x, 0, page.width - object.w);
  }
  object.h = Math.min(page.height - object.y, Math.max(object.h, requiredHeight));
}

function appendPdfTextPreview(element, object, beforeNode = null) {
  const padding = 4;
  const canvas = document.createElement("canvas");
  canvas.className = "pdf-text-preview";
  if ((object.type === "text" && object.matchedTextStyle) || isMultilineTextObject(object)) {
    canvas.classList.add("clip-to-box");
  }
  canvas.width = Math.max(1, Math.ceil(object.w + padding * 2));
  canvas.height = Math.max(1, Math.ceil(object.h + padding * 2));
  Object.assign(canvas.style, {
    left: `${-padding}px`,
    top: `${-padding}px`,
    width: `${canvas.width}px`,
    height: `${canvas.height}px`,
  });

  const context = canvas.getContext("2d");
  context.fillStyle = object.color || "#313b40";
  context.globalAlpha = Number.isFinite(object.textOpacity) ? object.textOpacity : 1;
  context.font = canvasFont(object, object.fontSize);
  context.textBaseline = "alphabetic";
  const scaleX = Number.isFinite(object.textScaleX) ? object.textScaleX : 1;
  const lines = canvasTextLines(context, object, Math.max(1, object.w / scaleX));
  const lineHeight = Number(object.lineHeight) || object.fontSize * 1.2;
  const baselineOffset = object.baselineOffset || object.fontSize * 0.9;
  const linesInsideBox = Math.max(1, Math.floor(Math.max(0, object.h - baselineOffset) / lineHeight) + 1);
  const maximumLines = (object.type === "pdfText" || object.matchedTextStyle) && !isMultilineTextObject(object)
    ? lines.length
    : linesInsideBox;
  lines.slice(0, maximumLines).forEach((line, index) => {
    const measured = context.measureText(line).width * scaleX;
    let x = padding;
    if (object.align === "center") x = padding + (object.w - measured) / 2;
    if (object.align === "right") x = padding + object.w - measured;
    const baseline = padding + (object.baselineOffset || object.fontSize * 0.9);
    drawScaledText(context, object, line, x, baseline + index * lineHeight);
  });

  element.classList.add("canvas-rendered");
  if (beforeNode) element.insertBefore(canvas, beforeNode);
  else element.append(canvas);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[character]);
}

function select(id, render = true) {
  state.selected = id;
  if (render) {
    renderObjects();
  } else {
    $$(".object.selected").forEach((element) => element.classList.remove("selected"));
    if (id) $(`.object[data-id="${id}"]`)?.classList.add("selected");
  }
  renderProperties();
}

function onObjectDown(event) {
  const id = event.currentTarget.dataset.id;
  const object = state.objects.find((candidate) => candidate.id === id);
  if (!object) return;
  select(id, false);
  const element = event.currentTarget;

  if (event.target.closest("td")) {
    makeCellEditable(event.target.closest("td"), object);
    return;
  }

  state.drag = {
    id,
    mode: event.target.classList.contains("handle") ? "resize" : "move",
    startX: event.clientX,
    startY: event.clientY,
    x: object.x,
    y: object.y,
    w: object.w,
    h: object.h,
    before: snapshot(),
    moved: false,
  };
  element.setPointerCapture(event.pointerId);
  element.onpointermove = onDrag;
  element.onpointerup = endDrag;
  event.preventDefault();
}

function onDrag(event) {
  const drag = state.drag;
  const object = state.objects.find((candidate) => candidate.id === drag.id);
  const dx = (event.clientX - drag.startX) / state.zoom;
  const dy = (event.clientY - drag.startY) / state.zoom;
  if (!drag.moved && Math.hypot(dx, dy) < 3) return;
  drag.moved = true;
  const page = state.pages[object.page];
  if (object.type.startsWith("pdf")) object.modified = true;

  if (drag.mode === "move") {
    object.x = clamp(drag.x + dx, 0, page.width - object.w);
    object.y = clamp(drag.y + dy, 0, page.height - object.h);
  } else {
    object.w = clamp(drag.w + dx, 5, page.width - object.x);
    object.h = clamp(drag.h + dy, 5, page.height - object.y);
  }
  Object.assign(event.currentTarget.style, {
    left: `${object.x}px`,
    top: `${object.y}px`,
    width: `${object.w}px`,
    height: `${object.h}px`,
  });
  if ((object.type === "pdfText" && object.modified) || (object.type === "text" && object.matchedTextStyle)) {
    event.currentTarget.querySelector(".pdf-text-preview")?.remove();
    appendPdfTextPreview(event.currentTarget, object, event.currentTarget.querySelector(".handle"));
  }
}

function endDrag(event) {
  if (!state.drag) return;
  const drag = state.drag;
  const object = state.objects.find((candidate) => candidate.id === drag.id);
  if (drag.moved) pushHistory(drag.before);
  state.drag = null;
  event.currentTarget.onpointermove = null;
  event.currentTarget.onpointerup = null;
  if (!drag.moved && drag.mode === "move" && ["text", "pdfText"].includes(object?.type)) {
    startTextEdit(drag.id);
    return;
  }
  renderObjects();
  renderProperties();
}

function startTextEdit(id) {
  const object = state.objects.find((candidate) => candidate.id === id);
  if (!object) return;
  const before = snapshot();
  if (object.type === "pdfText") {
    startPdfTextEdit(object, before);
    return;
  }
  select(id);
  const element = $(`.object[data-id="${id}"]`);
  if (!element) return;

  element.classList.add("editing", "modified");
  element.textContent = "";

  const editor = document.createElement("textarea");
  editor.className = "text-inline-editor";
  editor.value = object.text;
  if (object.matchedTextStyle && !isMultilineTextObject(object)) editor.wrap = "off";
  editor.setAttribute("aria-label", "Edit added text");
  element.append(editor);
  editor.addEventListener("pointerdown", (event) => event.stopPropagation());

  let cancelled = false;
  let finished = false;
  editor.oninput = () => {
    object.text = editor.value;
  };
  editor.onblur = () => {
    if (finished) return;
    finished = true;
    if (cancelled) {
      restore(before);
      return;
    }
    object.text = editor.value.trimEnd();
    pushHistory(before);
    renderObjects();
    renderProperties();
    toast("Text change applied");
  };
  editor.onkeydown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      cancelled = true;
      editor.blur();
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      editor.blur();
    }
    event.stopPropagation();
  };

  requestAnimationFrame(() => {
    editor.focus({ preventScroll: true });
    editor.select();
  });
}

function startPdfTextEdit(object, before) {
  const multiline = isMultilineTextObject(object);
  object.modified = true;
  fitPdfTextBox(object);
  select(object.id);
  const element = $(`.object[data-id="${object.id}"]`);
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
  editor.addEventListener("pointerdown", (event) => event.stopPropagation());

  let cancelled = false;
  let finished = false;
  const redraw = () => {
    if (multiline) {
      // The textarea is the sole renderer while editing. Do not rewrite its
      // value here: doing so resets the browser's live selection/caret state.
      object.text = editor.value;
      return;
    }
    object.text = editor.value.replace(/[\r\n]+/g, " ");
    if (editor.value !== object.text) editor.value = object.text;
    fitPdfTextBox(object);
    Object.assign(element.style, {
      left: `${object.x}px`,
      top: `${object.y}px`,
      width: `${object.w}px`,
      height: `${object.h}px`,
    });
    element.querySelector(".pdf-text-preview")?.remove();
    appendPdfTextPreview(element, object, editor);
  };

  editor.oninput = redraw;
  editor.onblur = () => {
    if (finished) return;
    finished = true;
    if (cancelled) {
      restore(before);
      return;
    }
    object.text = editor.value.trimEnd();
    pushHistory(before);
    renderObjects();
    renderProperties();
    toast("Text change applied");
  };
  editor.onkeydown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      cancelled = true;
      editor.blur();
    } else if (event.key === "Enter" && !multiline) {
      event.preventDefault();
      editor.blur();
    } else if (event.key === "Enter" && multiline && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      editor.blur();
    }
    event.stopPropagation();
  };

  redraw();
  editor.focus({ preventScroll: true });
  if (multiline) {
    editor.setSelectionRange(editor.value.length, editor.value.length);
  } else {
    editor.select();
  }
}

function makeCellEditable(cell, object) {
  const column = [...cell.parentElement.children].indexOf(cell);
  const row = [...cell.parentElement.parentElement.children].indexOf(cell.parentElement);
  const before = snapshot();
  cell.contentEditable = "true";
  cell.focus();
  cell.onblur = () => {
    object.cells[row][column] = cell.innerText;
    cell.contentEditable = "false";
    pushHistory(before);
    renderObjects();
  };
}

function getDetectedRow(object) {
  if (!object || object.type !== "pdfText" || object.deleted) return null;
  const center = object.sourceY + object.sourceH / 2;
  const tolerance = Math.max(4, object.sourceH * 0.45);
  const cells = state.objects.filter((candidate) => {
    if (candidate.type !== "pdfText" || candidate.page !== object.page || candidate.deleted) return false;
    const candidateCenter = candidate.sourceY + candidate.sourceH / 2;
    return Math.abs(candidateCenter - center) <= tolerance;
  });
  if (cells.length < 2) return null;
  const left = Math.min(...cells.map((cell) => cell.sourceX));
  const right = Math.max(...cells.map((cell) => cell.sourceX + cell.sourceW));
  if (right - left < state.pages[object.page].width * 0.25) return null;
  return cells.sort((a, b) => a.sourceX - b.sourceX);
}

function overlapWidth(leftA, rightA, leftB, rightB) {
  return Math.max(0, Math.min(rightA, rightB) - Math.max(leftA, leftB));
}

function groupByVerticalCenter(objects, tolerance = 3) {
  const groups = [];
  for (const object of [...objects].sort((a, b) => a.center - b.center)) {
    const group = groups.at(-1);
    if (!group || Math.abs(object.center - group.center) > tolerance) {
      groups.push({ items: [object], center: object.center });
      continue;
    }
    group.items.push(object);
    group.center = group.items.reduce((sum, item) => sum + item.center, 0) / group.items.length;
  }
  return groups;
}

function getSeparatorGroups(pageIndex) {
  const page = state.pages[pageIndex];
  const thinGraphics = state.objects
    .filter((object) => object.page === pageIndex && object.type === "pdfGraphic" && !object.deleted && object.sourceH <= 14 && object.sourceW >= page.width * 0.06)
    .map((object) => ({ object, center: object.sourceY + object.sourceH / 2 }));

  return groupByVerticalCenter(thinGraphics, 3)
    .map((group) => {
      const items = group.items.map((item) => item.object);
      const left = Math.min(...items.map((item) => item.sourceX));
      const right = Math.max(...items.map((item) => item.sourceX + item.sourceW));
      return {
        items,
        center: group.center,
        top: Math.min(...items.map((item) => item.sourceY)),
        bottom: Math.max(...items.map((item) => item.sourceY + item.sourceH)),
        left,
        right,
      };
    })
    .filter((group) => group.items.length >= 1 && group.right - group.left >= page.width * 0.25);
}

function geometryFromSeparators(object, row) {
  const rowCenter = row.reduce((sum, cell) => sum + cell.sourceY + cell.sourceH / 2, 0) / row.length;
  const rowLeft = Math.min(...row.map((cell) => cell.sourceX));
  const rowRight = Math.max(...row.map((cell) => cell.sourceX + cell.sourceW));
  const groups = getSeparatorGroups(object.page)
    .filter((group) => overlapWidth(group.left, group.right, rowLeft, rowRight) >= (rowRight - rowLeft) * 0.5)
    .sort((a, b) => a.center - b.center);
  const above = [...groups].reverse().find((group) => group.center < rowCenter);
  const below = groups.find((group) => group.center > rowCenter);
  if (!above || !below) return null;

  const rowHeight = below.top - above.top;
  if (rowHeight < 8 || rowHeight > state.pages[object.page].height * 0.12) return null;
  const compatible = groups.filter((group) => {
    const common = overlapWidth(group.left, group.right, above.left, above.right);
    return common >= Math.min(group.right - group.left, above.right - above.left) * 0.65;
  });
  let last = below;
  for (const group of compatible.filter((candidate) => candidate.center > below.center)) {
    if (group.center - last.center > rowHeight * 1.8) break;
    last = group;
  }
  const relevant = compatible.filter((group) => group.center >= above.center && group.center <= last.center);
  const left = Math.min(...relevant.map((group) => group.left));
  const right = Math.max(...relevant.map((group) => group.right));

  return {
    method: "separators",
    page: object.page,
    x: left,
    w: right - left,
    cutTop: above.top,
    cutBottom: below.top,
    tableBottom: last.bottom,
  };
}

function getTextRowGroups(pageIndex) {
  const page = state.pages[pageIndex];
  const text = state.objects
    .filter((object) => object.page === pageIndex && object.type === "pdfText" && !object.deleted)
    .map((object) => ({ object, center: object.sourceY + object.sourceH / 2 }));
  const groups = groupByVerticalCenter(text, 4).map((group) => {
    const items = group.items.map((item) => item.object);
    const left = Math.min(...items.map((item) => item.sourceX));
    const right = Math.max(...items.map((item) => item.sourceX + item.sourceW));
    return { items, center: group.center, left, right };
  });
  return groups.filter((group) => group.items.length >= 2 && group.right - group.left >= page.width * 0.25);
}

function geometryFromTextRows(object) {
  const groups = getTextRowGroups(object.page).sort((a, b) => a.center - b.center);
  const index = groups.findIndex((group) => group.items.some((item) => item.id === object.id));
  if (index < 0) return null;
  const current = groups[index];
  const nearbyGaps = [];
  for (let cursor = Math.max(1, index - 3); cursor <= Math.min(groups.length - 1, index + 4); cursor += 1) {
    const gap = groups[cursor].center - groups[cursor - 1].center;
    if (gap >= 8 && gap <= state.pages[object.page].height * 0.08) nearbyGaps.push(gap);
  }
  if (!nearbyGaps.length) return null;
  nearbyGaps.sort((a, b) => a - b);
  const rowHeight = nearbyGaps[Math.floor(nearbyGaps.length / 2)];
  let first = index;
  let last = index;
  while (first > 0 && groups[first].center - groups[first - 1].center <= rowHeight * 1.8) first -= 1;
  while (last < groups.length - 1 && groups[last + 1].center - groups[last].center <= rowHeight * 1.8) last += 1;
  if (last === first) return null;
  const run = groups.slice(first, last + 1);
  const padding = 6;
  const left = Math.max(0, Math.min(...run.map((group) => group.left)) - padding);
  const right = Math.min(state.pages[object.page].width, Math.max(...run.map((group) => group.right)) + padding);
  const cutTop = current.center - rowHeight / 2;

  return {
    method: "text",
    page: object.page,
    x: left,
    w: right - left,
    cutTop,
    cutBottom: cutTop + rowHeight,
    tableBottom: groups[last].center + rowHeight / 2,
  };
}

function getDetectedTableGeometry(object, row = getDetectedRow(object)) {
  if (!row) return null;
  return geometryFromSeparators(object, row) || geometryFromTextRows(object);
}

function applyRowCollapse(context, collapse, scale) {
  const sourceX = Math.max(0, Math.round(collapse.x * scale));
  const sourceY = Math.max(0, Math.round(collapse.cutBottom * scale));
  const destinationY = Math.max(0, Math.round(collapse.cutTop * scale));
  const width = Math.min(context.canvas.width - sourceX, Math.round(collapse.w * scale));
  const sourceHeight = Math.min(context.canvas.height - sourceY, Math.round((collapse.tableBottom - collapse.cutBottom) * scale));
  const clearHeight = Math.min(context.canvas.height - destinationY, Math.round((collapse.tableBottom - collapse.cutTop) * scale));
  if (width <= 0 || sourceHeight <= 0 || clearHeight <= 0) return;

  const buffer = document.createElement("canvas");
  buffer.width = width;
  buffer.height = sourceHeight;
  buffer.getContext("2d").drawImage(context.canvas, sourceX, sourceY, width, sourceHeight, 0, 0, width, sourceHeight);
  context.fillStyle = "#ffffff";
  context.fillRect(sourceX, destinationY, width, clearHeight);
  context.drawImage(buffer, 0, 0, width, sourceHeight, sourceX, destinationY, width, sourceHeight);
}

function renderRowCollapsePreview(layer, pageIndex) {
  const collapses = state.objects.filter((object) => object.page === pageIndex && object.type === "rowCollapse");
  if (!collapses.length) return;
  const original = $$(".pdf-canvas")[pageIndex];
  if (!original) return;
  const preview = document.createElement("canvas");
  preview.className = "row-collapse-preview";
  preview.width = original.width;
  preview.height = original.height;
  const context = preview.getContext("2d");
  context.drawImage(original, 0, 0, original.width, original.height);
  const scale = original.width / state.pages[pageIndex].width;
  collapses.forEach((collapse) => applyRowCollapse(context, collapse, scale));
  layer.append(preview);
}

function objectBounds(object) {
  const x = Number.isFinite(object.sourceX) ? object.sourceX : object.x;
  const y = Number.isFinite(object.sourceY) ? object.sourceY : object.y;
  const w = Number.isFinite(object.sourceW) ? object.sourceW : object.w;
  const h = Number.isFinite(object.sourceH) ? object.sourceH : object.h;
  return { x, y, w, h, centerY: y + h / 2 };
}

function collapseDetectedRow(object) {
  const row = getDetectedRow(object);
  const geometry = getDetectedTableGeometry(object, row);
  if (!row || !geometry) return false;
  const rowHeight = geometry.cutBottom - geometry.cutTop;
  const tableRight = geometry.x + geometry.w;
  const overlapsTable = (candidate) => {
    const bounds = objectBounds(candidate);
    return overlapWidth(bounds.x, bounds.x + bounds.w, geometry.x, tableRight) > 0;
  };

  state.objects = state.objects.filter((candidate) => {
    if (candidate.page !== object.page || candidate.type === "rowCollapse" || !overlapsTable(candidate)) return true;
    const { centerY } = objectBounds(candidate);
    return centerY < geometry.cutTop || centerY >= geometry.cutBottom;
  });

  for (const candidate of state.objects) {
    if (candidate.page !== object.page || candidate.type === "rowCollapse" || !overlapsTable(candidate)) continue;
    const { centerY } = objectBounds(candidate);
    if (centerY < geometry.cutBottom || centerY > geometry.tableBottom + 4) continue;
    candidate.y -= rowHeight;
    if (Number.isFinite(candidate.sourceY)) candidate.sourceY -= rowHeight;
  }

  state.objects.push({
    id: uid(),
    type: "rowCollapse",
    page: object.page,
    x: geometry.x,
    y: geometry.cutTop,
    w: geometry.w,
    h: geometry.tableBottom - geometry.cutTop,
    cutTop: geometry.cutTop,
    cutBottom: geometry.cutBottom,
    tableBottom: geometry.tableBottom,
    method: geometry.method,
  });
  state.selected = null;
  return true;
}

function renderProperties() {
  const panel = $("#properties");
  const object = state.objects.find((candidate) => candidate.id === state.selected);
  if (!object) {
    panel.className = "panel-empty";
    panel.innerHTML = state.pdfDoc
      ? `<strong>Inspect PDF elements</strong><br><br>Hover and click text, images, table borders, lines, or vector shapes.<div class="secure-note">Export rebuilds visible text as genuine PDF text and omits deleted source glyphs.</div>`
      : "Select an object to edit its properties.";
    return;
  }

  panel.className = "panel";
  const label = object.type === "pdfText"
    ? "Existing PDF text"
    : object.type === "pdfImage"
      ? "Embedded PDF image"
      : object.type === "pdfGraphic"
        ? object.flattenedRegion ? "Flattened PDF region" : "PDF vector or painted region"
        : `${object.type} object`;
  let html = `<div class="group-label" style="margin-bottom:12px">${label}</div>
    <div class="property-grid geometry-grid">
      <div class="field"><label>X</label><input data-prop="x" type="number" value="${Math.round(object.x)}"></div>
      <div class="field"><label>Y</label><input data-prop="y" type="number" value="${Math.round(object.y)}"></div>
      <div class="field"><label>Width</label><input data-prop="w" type="number" value="${Math.round(object.w)}"></div>
      <div class="field"><label>Height</label><input data-prop="h" type="number" value="${Math.round(object.h)}"></div>
    </div>`;

  if (object.flattenedRegion) {
    html += `<div class="secure-note">This PDF page is a flattened image. This visual region can be moved, resized, or removed, but its text cannot be recovered without OCR.</div>`;
  }

  if (object.type === "text" || object.type === "pdfText") {
    const showsOpacity = object.type === "pdfText" || object.matchedTextStyle;
    const opacityField = showsOpacity
      ? `<div class="field"><label>Opacity</label><input data-prop="textOpacityPercent" type="number" min="10" max="100" step="1" value="${Math.round((object.textOpacity ?? 1) * 100)}"></div>`
      : "";
    html += `<div class="field"><label>Text</label><textarea data-prop="text" rows="4">${escapeHtml(object.text)}</textarea></div>
      <div class="property-grid text-control-grid${showsOpacity ? " has-opacity" : ""}">
        <div class="field"><label>Font size</label><input data-prop="fontSize" type="number" min="6" max="96" value="${object.fontSize}"></div>
        <div class="field"><label>Color</label><input data-prop="color" type="color" value="${object.color}"></div>
        ${opacityField}
      </div>
      <div class="field"><label>Alignment</label><select data-prop="align">
        <option ${object.align === "left" ? "selected" : ""}>left</option>
        <option ${object.align === "center" ? "selected" : ""}>center</option>
        <option ${object.align === "right" ? "selected" : ""}>right</option>
      </select></div>
      <div class="field"><label>Reusable text style</label><textarea data-text-style rows="5" spellcheck="false">${escapeHtml(textStyleDescriptor(object))}</textarea></div>
      <div class="text-style-actions">
        <button class="btn" data-action="copy-text-style">Copy style</button>
        <button class="btn" data-action="apply-text-style">Apply style</button>
      </div>
      <p class="helper">Copy this string from existing PDF text, paste it into another text box, then apply it. It includes the font, size, color, alignment, width scaling, baseline, and ink opacity.</p>`;
    if (object.type === "pdfText") {
      html += `<p class="helper">Matched from PDF: ${escapeHtml(object.fontDisplayName || object.fontFamily || "embedded font")}, ${object.fontWeight >= 700 ? "bold" : "regular"}, ${escapeHtml(object.color || "#172033")}. Ink opacity is calibrated from the original rendered pixels.</p>`;
    } else if (object.matchedTextStyle) {
      html += `<p class="helper">Using a copied PDF text style. The exact embedded font is reused while it is available in the opened PDF; otherwise the named fallback family is used.</p>`;
    }
  }
  if (object.type === "whiteout") {
    html += `<div class="field"><label>Cover color</label><input data-prop="color" type="color" value="${object.color}"></div>`;
  }

  html += `<div class="property-actions">
    <button class="btn" data-action="cancel-properties">Cancel</button>
    <button class="btn primary" data-action="apply-properties">Apply</button>
  </div>`;

  if (object.type === "pdfImage") html += `<button class="btn" data-action="replace-image" style="width:100%">Replace image</button>`;
  if (object.type === "pdfGraphic") html += `<p class="helper">This is a painted vector region. You can move, resize, or remove it; its internal PDF path is not semantic.</p>`;

  const detectedRow = getDetectedRow(object);
  const detectedTable = getDetectedTableGeometry(object, detectedRow);
  if (detectedTable) {
    html += `<button class="btn danger" data-action="remove-detected-row" style="width:100%;margin-top:10px">Remove detected table row</button>
      <p class="helper">Removes the complete row band, including its upper separator, and shifts every detected row and total below it upward.</p>`;
  }

  if (object.type === "table") {
    html += `<div class="table-actions">
      <button class="btn" data-action="add-row">+ Row</button>
      <button class="btn" data-action="add-col">+ Column</button>
      <button class="btn" data-action="remove-row">− Row</button>
      <button class="btn" data-action="remove-col">− Column</button>
    </div><p class="helper">Double-click a cell to edit it.</p>`;
  }

  html += `<button class="btn danger" data-action="delete" style="width:100%;margin-top:16px">${object.type.startsWith("pdf") ? "Remove from PDF" : "Delete object"}</button>`;
  panel.innerHTML = html;
  panel.querySelectorAll("[data-prop]").forEach((input) => {
    const markDirty = () => { input.dataset.dirty = "true"; };
    input.addEventListener("input", markDirty);
    input.addEventListener("change", markDirty);
  });
  panel.querySelectorAll("[data-action]").forEach((button) => {
    button.onclick = () => propertyAction(button.dataset.action, object);
  });
}

function applyPropertyControls(object, { onlyDirty = false, preservePastedStyle = false } = {}) {
  const numeric = new Set(["x", "y", "w", "h", "fontSize", "textOpacityPercent"]);
  const textStyleProperties = new Set(["fontSize", "color", "align", "textOpacityPercent"]);
  $("#properties").querySelectorAll("[data-prop]").forEach((input) => {
    const key = input.dataset.prop;
    const dirty = input.dataset.dirty === "true";
    if (onlyDirty && !dirty) return;
    if (preservePastedStyle && textStyleProperties.has(key) && !dirty) return;
    const value = numeric.has(key) ? Number(input.value) : input.value;
    if (numeric.has(key) && !Number.isFinite(value)) return;
    if (key === "textOpacityPercent") {
      object.textOpacity = clamp(value / 100, 0.1, 1);
      return;
    }
    object[key] = value;
  });
}

function applyProperties(object) {
  const styleInput = $("#properties [data-text-style]");
  let pastedStyle = null;
  if (styleInput && styleInput.value.trim() !== styleInput.defaultValue.trim()) {
    try {
      pastedStyle = parseTextStyleDescriptor(styleInput.value);
    } catch {
      toast("That text style string is not valid");
      return;
    }
  }
  const before = snapshot();
  if (pastedStyle) applyTextStyle(object, pastedStyle);
  applyPropertyControls(object, { preservePastedStyle: Boolean(pastedStyle) });

  const page = state.pages[object.page];
  object.w = clamp(object.w, 1, page.width);
  object.h = clamp(object.h, 1, page.height);
  object.x = clamp(object.x, 0, page.width - object.w);
  object.y = clamp(object.y, 0, page.height - object.h);
  if (object.fontSize !== undefined) object.fontSize = clamp(object.fontSize, 6, 96);
  if (object.type.startsWith("pdf")) {
    object.modified = true;
    object.deleted = false;
  }
  if (object.type === "pdfText") fitPdfTextBox(object);

  pushHistory(before);
  renderObjects();
  renderProperties();
  toast("Changes applied");
}

function propertyAction(action, object) {
  if (action === "copy-text-style") {
    const input = $("#properties [data-text-style]");
    input.focus();
    input.select();
    const fallback = () => document.execCommand("copy");
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(input.value).catch(fallback);
    } else {
      fallback();
    }
    toast("Text style copied");
    return;
  }
  if (action === "apply-text-style") {
    const before = snapshot();
    try {
      applyTextStyle(object, parseTextStyleDescriptor($("#properties [data-text-style]").value));
    } catch {
      toast("That text style string is not valid");
      return;
    }
    applyPropertyControls(object, { onlyDirty: true });
    if (object.type.startsWith("pdf")) {
      object.modified = true;
      object.deleted = false;
    }
    if (object.type === "pdfText") fitPdfTextBox(object);
    pushHistory(before);
    renderObjects();
    renderProperties();
    toast("Text style applied");
    return;
  }
  if (action === "apply-properties") {
    applyProperties(object);
    return;
  }
  if (action === "cancel-properties") {
    renderProperties();
    toast("Draft changes discarded");
    return;
  }
  if (action === "replace-image") {
    state.replaceTarget = object.id;
    $("#imageInput").click();
    return;
  }

  const before = snapshot();
  if (action === "delete") {
    if (object.type.startsWith("pdf")) {
      object.deleted = true;
      object.modified = true;
      toast("Element removed - Undo restores it");
    } else {
      state.objects = state.objects.filter((candidate) => candidate.id !== object.id);
      toast("Object deleted");
    }
    state.selected = null;
  } else if (action === "remove-detected-row") {
    if (!collapseDetectedRow(object)) {
      toast("A complete table row and its boundaries were not detected");
      return;
    }
    toast("Row removed and rows below shifted upward");
  } else if (action === "add-row") {
    const rowHeight = object.h / object.cells.length;
    object.cells.push(Array(object.cells[0].length).fill(""));
    object.h += rowHeight;
  } else if (action === "remove-row" && object.cells.length > 1) {
    const rowHeight = object.h / object.cells.length;
    object.cells.pop();
    object.h -= rowHeight;
  } else if (action === "add-col") {
    object.cells.forEach((row) => row.push(""));
  } else if (action === "remove-col" && object.cells[0].length > 1) {
    object.cells.forEach((row) => row.pop());
  }

  pushHistory(before);
  renderObjects();
  renderProperties();
}

$("#imageInput").onchange = async (event) => {
  const file = event.target.files[0];
  if (!file || !state.pdfDoc) return;
  const source = await fileData(file);
  const before = snapshot();
  if (state.replaceTarget) {
    const object = state.objects.find((candidate) => candidate.id === state.replaceTarget);
    if (object) {
      object.src = source;
      object.modified = true;
      object.deleted = false;
      select(object.id);
    }
    state.replaceTarget = null;
  } else {
    state.objects.push({ id: uid(), type: "image", page: 0, x: 55, y: 55, w: 220, h: 150, src: source, name: file.name });
    select(state.objects.at(-1).id);
  }
  pushHistory(before);
  renderObjects();
  event.target.value = "";
};

function fileData(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(file);
  });
}

$("#cancelTable").onclick = () => {
  $("#tableModal").classList.remove("open");
  setTool("select");
};

$("#confirmTable").onclick = () => {
  if (!state.pdfDoc) return toast("Open a PDF first");
  const rows = clamp(Number($("#tableRows").value), 1, 30);
  const columns = clamp(Number($("#tableCols").value), 1, 12);
  const before = snapshot();
  state.objects.push({
    id: uid(),
    type: "table",
    page: 0,
    x: 55,
    y: 55,
    w: 420,
    h: rows * 34,
    cells: Array.from({ length: rows }, () => Array(columns).fill("")),
  });
  pushHistory(before);
  $("#tableModal").classList.remove("open");
  setTool("select");
  renderObjects();
  select(state.objects.at(-1).id);
};

async function saveProject() {
  if (!state.pdfBytes) return toast("Open a PDF first");
  const project = {
    format: "paperwork-project",
    version: 7,
    name: $("#docName").value,
    pdf: Array.from(state.pdfBytes),
    objects: state.objects,
  };
  download(new Blob([JSON.stringify(project)], { type: "application/json" }), `${safeName()}.paperwork`);
  toast("Editable project saved");
}

$("#saveProjectBtn").onclick = saveProject;
$("#openProjectBtn").onclick = () => $("#projectInput").click();
$("#projectInput").onchange = async (event) => {
  try {
    const project = JSON.parse(await event.target.files[0].text());
    if (project.format !== "paperwork-project") throw new Error("Invalid project");
    await loadPdf({ name: `${project.name}.pdf` }, new Uint8Array(project.pdf));
    state.objects = mergeProjectObjects(project.objects || [], state.objects, project.version || 1);
    rehydrateEmbeddedFonts();
    $("#docName").value = project.name;
    renderObjects();
    renderProperties();
    toast("Project reopened");
  } catch (error) {
    console.error(error);
    toast("Invalid project file");
  }
};

function safeName() {
  return ($("#docName").value || "document").replace(/[^a-z0-9._-]+/gi, "-");
}

function rehydrateEmbeddedFonts() {
  for (const object of state.objects) {
    if ((object.type !== "pdfText" && object.type !== "text") || !object.fontRawName) continue;
    const currentFamily = state.fontFaces[object.fontRawName];
    if (currentFamily) {
      object.fontCssFamily = currentFamily;
      object.usesEmbeddedFont = true;
    }
  }
}

function mergeProjectObjects(savedObjects, detectedObjects, projectVersion) {
  const detectedText = detectedObjects.filter((object) => object.type === "pdfText");
  const appearanceKeys = [
    "color",
    "fontRawName",
    "fontDisplayName",
    "fontFamily",
    "fontCssFamily",
    "fontWeight",
    "fontStyle",
    "usesEmbeddedFont",
    "baselineOffset",
    "fontAscent",
    "fontDescent",
    "textScaleX",
    "textOpacity",
    "align",
  ];

  return savedObjects.map((savedObject) => {
    const saved = savedObject.type === "pdfText"
      && savedObject.multiline
      && savedObject.paragraphLines?.length > 1
      && projectVersion < 7
      ? { ...savedObject, text: String(savedObject.text || "").replace(/\s*[\r\n]+\s*/g, " ") }
      : savedObject;
    if (saved.type !== "pdfText" || projectVersion >= 6) return saved;
    const match = detectedText.find((candidate) => (
      candidate.page === saved.page
      && Math.abs(candidate.sourceX - saved.sourceX) <= 2
      && Math.abs(candidate.sourceY - saved.sourceY) <= 2
    ));
    if (!match) return saved;
    appearanceKeys.forEach((key) => { saved[key] = match[key]; });
    return saved;
  });
}

function download(blob, name) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function canvasTextLines(context, object, maxWidth) {
  if ((object.type === "pdfText" || object.matchedTextStyle) && !isMultilineTextObject(object)) {
    return String(object.text).split("\n");
  }
  return wrapTextLines(object.text, maxWidth, (value) => context.measureText(value).width);
}

async function exportPdf() {
  if (!state.pdfBytes) return;
  toast("Building sanitized editable PDF...");
  $("#exportBtn").disabled = true;
  try {
    if (!globalThis.fontkit) throw new Error("The editable font engine did not load");
    const hasUnsupportedFlattenedPage = state.pages.some((page, pageIndex) => (
      page.hasFullPageImage
      && (!state.embeddedEditMap || state.embeddedEditMap.version < 2)
      && !state.objects.some((object) => object.page === pageIndex && object.type === "pdfText" && !object.deleted)
    ));
    if (hasUnsupportedFlattenedPage) {
      throw new Error("This source is already flattened and needs OCR before editable export");
    }
    const editMap = buildSafeEditMap();
    const bytes = await buildSanitizedEditablePdf({
      sourceBytes: state.pdfBytes,
      pdfDocumentProxy: state.pdfDoc,
      pages: state.pages,
      objects: state.objects,
      editMap,
      editMapFilename: EDIT_MAP_FILE,
      pdfjsLib,
      PDFLib,
      fontkit: globalThis.fontkit,
      title: $("#docName").value || "Edited PDF",
      producer: "Paperwork client-side PDF editor",
    });
    download(new Blob([bytes], { type: "application/pdf" }), `${safeName()}.pdf`);
    toast("Sanitized editable PDF exported");
  } catch (error) {
    console.error(error);
    toast(error?.message || "Export failed");
  } finally {
    $("#exportBtn").disabled = false;
  }
}

function buildSafeEditMap() {
  const objects = collectVisibleTextObjects(state.objects).map((object) => ({
    type: "text",
    page: object.page,
    x: object.x,
    y: object.y,
    w: object.w,
    h: object.h,
    text: object.text,
    fontSize: object.fontSize,
    color: object.color,
    fontRawName: object.fontRawName,
    fontDisplayName: object.fontDisplayName,
    fontFamily: object.fontFamily,
    fontWeight: object.fontWeight,
    fontStyle: object.fontStyle,
    baselineOffset: object.baselineOffset,
    fontAscent: object.fontAscent,
    fontDescent: object.fontDescent,
    textScaleX: object.textScaleX,
    textOpacity: object.textOpacity,
    textRotation: object.textRotation,
    lineHeight: object.lineHeight,
    multiline: isMultilineTextObject(object),
    align: object.align,
  }));
  return {
    schema: "paperwork-edit-map",
    version: 3,
    coordinateSpace: "editor-css-pixels",
    pages: state.pages.map(({ width, height }) => ({ width, height })),
    objects,
  };
}

$("#exportBtn").onclick = exportPdf;
$("#undoBtn").onclick = undo;
$("#redoBtn").onclick = redo;

document.addEventListener("keydown", (event) => {
  if (event.target.matches("input,textarea,[contenteditable=true]")) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
    event.preventDefault();
    if (event.shiftKey) redo();
    else undo();
  }
  if ((event.key === "Delete" || event.key === "Backspace") && state.selected) {
    const object = state.objects.find((candidate) => candidate.id === state.selected);
    if (object) propertyAction("delete", object);
  }
  if (event.key === "Escape") {
    select(null);
    setTool("select");
  }
});

const stage = $("#stage");
["dragenter", "dragover"].forEach((name) => stage.addEventListener(name, (event) => {
  event.preventDefault();
  stage.classList.add("drop-active");
}));
["dragleave", "drop"].forEach((name) => stage.addEventListener(name, (event) => {
  event.preventDefault();
  stage.classList.remove("drop-active");
}));
stage.addEventListener("drop", (event) => {
  const file = event.dataTransfer.files[0];
  if (file?.type === "application/pdf") loadPdf(file);
});
