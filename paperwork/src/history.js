/** Undo/redo over whole-document snapshots of `state.objects`. */

import { HISTORY_LIMIT } from "./constants.js";
import { notify, state } from "./state.js";

/** Capture the current objects so a later change can be undone. */
export function snapshot() {
  return JSON.stringify(state.objects);
}

/** Record `before` as an undo step if the objects have changed since it was taken. */
export function pushHistory(before) {
  if (before === snapshot()) return;
  state.history.push(before);
  if (state.history.length > HISTORY_LIMIT) state.history.shift();
  state.future = [];
  notify({ history: true });
}

/** Replace the objects with a snapshot and clear the selection. */
export function restoreSnapshot(data) {
  state.objects = JSON.parse(data);
  state.selected = null;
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
