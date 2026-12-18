/** Shared constants for the editor. */

/** Scale used to render PDF pages into the editor (CSS pixels per PDF point). */
export const RENDER_SCALE = 1.35;

export const ZOOM_MIN = 0.4;
export const ZOOM_MAX = 2;
export const ZOOM_STEP = 0.1;

export const HISTORY_LIMIT = 60;

/** Name of the attachment that lets an exported PDF be reopened for editing. */
export const EDIT_MAP_FILE = "paperwork-edit-map.json";
export const EDIT_MAP_SCHEMA = "paperwork-edit-map";
export const EDIT_MAP_VERSION = 3;

export const PROJECT_FORMAT = "paperwork-project";
/** Version 8 stores the PDF as base64 (`pdfBase64`) instead of a number array (`pdf`). */
export const PROJECT_VERSION = 10;

/** Prefix of the copy/paste text-style string shown in the properties panel. */
export const TEXT_STYLE_PREFIX = "PWSTYLE1:";

/** Font size limits, in points as shown to the user and in editor pixels as stored. */
export const FONT_SIZE_MIN_PT = 4;
export const FONT_SIZE_MAX_PT = 400;
export const FONT_SIZE_MIN = FONT_SIZE_MIN_PT * RENDER_SCALE;
export const FONT_SIZE_MAX = FONT_SIZE_MAX_PT * RENDER_SCALE;

/** Colour of text added in the editor. */
export const NEW_TEXT_COLOR = "#172033";
/** Colour assumed for PDF text when none can be detected. */
export const FALLBACK_TEXT_COLOR = "#313b40";

/** Caps that keep pathological pages from producing thousands of objects. */
export const MAX_VECTOR_ELEMENTS_PER_PAGE = 500;
export const MAX_FLATTENED_REGIONS_PER_PAGE = 700;

export const TEXT_ALIGNMENTS = Object.freeze(["left", "center", "right"]);
