/**
 * Application state and a minimal change-notification bus.
 *
 * Modules mutate `state` directly and then call `notify()` with flags
 * describing what changed; `main.js` subscribes once and re-renders the
 * affected views. This keeps the view modules from importing each other.
 */

export const state = {
  /** Original bytes of the open PDF (Uint8Array). */
  pdfBytes: null,
  /** PDF.js document proxy. */
  pdfDoc: null,
  /** Per-page `{ width, height, pdfWidth, pdfHeight, hasFullPageImage }`, sizes in editor pixels / PDF points. */
  pages: [],
  /** Every editable object, in paint order. */
  objects: [],
  /** Id of the selected object, or null. */
  selected: null,
  tool: "select",
  zoom: 1,
  history: [],
  future: [],
  /** Raw PDF font name -> CSS family PDF.js registered for it. */
  fontFaces: {},
  /** Profiles of the fonts found in the PDF, most used first (see `document-fonts.js`). */
  fonts: [],
  /** Which characters each font of the PDF has glyphs for (see `collectSourceGlyphs`). */
  fontGlyphs: new Map(),
  /** Edit map attached to a PDF previously exported by Paperwork. */
  embeddedEditMap: null,
};

const listeners = new Set();

/** Register a listener called with the change flags passed to `notify`. */
export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Announce a state change.
 * @param {{ document?: boolean, objects?: boolean, selection?: boolean, history?: boolean }} change
 */
export function notify(change) {
  for (const listener of listeners) listener(change);
}

export function findObject(id) {
  return state.objects.find((candidate) => candidate.id === id);
}

export function selectedObject() {
  return state.selected ? findObject(state.selected) : undefined;
}

export function select(id) {
  state.selected = id;
  notify({ selection: true });
}
