/**
 * Undo/redo over whole-document snapshots of `state.objects`.
 *
 * A snapshot is a structural copy: containers are cloned, while strings
 * (including multi-megabyte image data URLs) are shared between snapshots
 * because they are immutable. That keeps a 60-step history cheap even for
 * image-heavy documents.
 */

import { HISTORY_LIMIT } from "./constants.js";
import { notify, state } from "./state.js";

/** Deep-copy plain JSON-like data, sharing primitive values. */
export function cloneData(value) {
  if (Array.isArray(value)) return value.map(cloneData);
  if (value && typeof value === "object") {
    const copy = {};
    for (const key of Object.keys(value)) copy[key] = cloneData(value[key]);
    return copy;
  }
  return value;
}

/** Structural equality for plain JSON-like data. */
export function sameData(first, second) {
  if (first === second) return true;
  if (!first || !second || typeof first !== "object" || typeof second !== "object") return false;
  if (Array.isArray(first) !== Array.isArray(second)) return false;
  const firstKeys = Object.keys(first);
  if (firstKeys.length !== Object.keys(second).length) return false;
  return firstKeys.every((key) => Object.hasOwn(second, key) && sameData(first[key], second[key]));
}

/** Capture the current objects so a later change can be undone. */
export function snapshot() {
  return cloneData(state.objects);
}

/** Whether the objects differ from a snapshot taken earlier. */
export function hasChangedSince(before) {
  return !sameData(before, state.objects);
}

/** Record `before` as an undo step if the objects have changed since it was taken. */
export function pushHistory(before) {
  if (!hasChangedSince(before)) return;
  state.history.push(before);
  if (state.history.length > HISTORY_LIMIT) state.history.shift();
  state.future = [];
  notify({ history: true });
}

/**
 * Replace the objects with a snapshot. The selection is cleared unless
 * `keepSelection` is set and the selected object still exists.
 */
export function restoreSnapshot(data, { keepSelection = false } = {}) {
  // Copy again so later edits cannot alter the stored history entry.
  state.objects = cloneData(data);
  const stillExists = state.objects.some((object) => object.id === state.selected && !object.deleted);
  if (!keepSelection || !stillExists) state.selected = null;
  notify({ objects: true, selection: true, history: true });
}

/** Record an undo step for a finished change and re-render. */
export function commit(before) {
  pushHistory(before);
  notify({ objects: true });
}

export function undo() {
  if (!state.history.length) return;
  state.future.push(snapshot());
  restoreSnapshot(state.history.pop());
}

export function redo() {
  if (!state.future.length) return;
  state.history.push(snapshot());
  restoreSnapshot(state.future.pop());
}

export function clearHistory() {
  state.history = [];
  state.future = [];
  notify({ history: true });
}
