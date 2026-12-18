import { $ } from "../utils/dom.js";

const VISIBLE_MS = 2200;
let hideTimer;

/** Show a short status message in the bottom-left corner. */
export function toast(message) {
  const status = $("#status");
  status.textContent = message;
  status.classList.add("show");
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => status.classList.remove("show"), VISIBLE_MS);
}
