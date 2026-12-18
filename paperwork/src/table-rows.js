/** Heuristic detection and removal of rows in tables that exist in the source PDF. */

import { overlapWidth, sourceBounds } from "../lib/geometry.js";
import { state } from "./state.js";
import { uid } from "./utils/id.js";

const centerYOf = (object) => {
  const bounds = sourceBounds(object);
  return bounds.y + bounds.h / 2;
};

/**
 * The PDF text runs sharing a line with `object`, left to right, when together
 * they look like a table row (two or more runs spanning a quarter of the page).
 */
export function getDetectedRow(object) {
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

/** Cluster `{ center }` items whose vertical centres lie within `tolerance` of each other. */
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

/** Thin, wide graphics on a page (candidate table rules), grouped by vertical position. */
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

/** Locate a row's band from the horizontal rules directly above and below it. */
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

/** Fallback for tables without rules: infer the band from the spacing of nearby text rows. */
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

/**
 * Geometry of the table row containing `object`:
 * `{ method, page, x, w, cutTop, cutBottom, tableBottom }`, or null.
 */
export function getDetectedTableGeometry(object, row = getDetectedRow(object)) {
  if (!row) return null;
  return geometryFromSeparators(object, row) || geometryFromTextRows(object);
}

/**
 * Remove the table row containing `object`: drop the objects inside its band,
 * shift everything below it (down to the table's end) upward, and record a
 * `rowCollapse` object so the page background is shifted the same way.
 * Returns false when no row could be detected.
 */
export function collapseDetectedRow(object) {
  const row = getDetectedRow(object);
  const geometry = getDetectedTableGeometry(object, row);
  if (!row || !geometry) return false;
  const rowHeight = geometry.cutBottom - geometry.cutTop;
  const tableRight = geometry.x + geometry.w;
  const overlapsTable = (candidate) => {
    const bounds = sourceBounds(candidate);
    return overlapWidth(bounds.x, bounds.x + bounds.w, geometry.x, tableRight) > 0;
  };

  state.objects = state.objects.filter((candidate) => {
    if (candidate.page !== object.page || candidate.type === "rowCollapse" || !overlapsTable(candidate)) return true;
    const centerY = centerYOf(candidate);
    return centerY < geometry.cutTop || centerY >= geometry.cutBottom;
  });

  for (const candidate of state.objects) {
    if (candidate.page !== object.page || candidate.type === "rowCollapse" || !overlapsTable(candidate)) continue;
    const centerY = centerYOf(candidate);
    if (centerY < geometry.cutBottom || centerY > geometry.tableBottom + 4) continue;
    candidate.y -= rowHeight;
    if (Number.isFinite(candidate.sourceY)) candidate.sourceY -= rowHeight;
    // The lines of a paragraph carry their own source positions.
    for (const line of candidate.paragraphLines || []) {
      if (Number.isFinite(line.y)) line.y -= rowHeight;
      if (Number.isFinite(line.baseline)) line.baseline -= rowHeight;
    }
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
