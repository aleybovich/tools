/** Single import point for the vendored PDF.js build, with its worker configured. */

import * as pdfjsLib from "../../vendor/pdf.min.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("../../vendor/pdf.worker.min.mjs", import.meta.url).href;

export { pdfjsLib };
