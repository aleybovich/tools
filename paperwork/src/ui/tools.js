/** The tool rail on the left: select, text, erase, image, table. */

import { state } from "../state.js";
import { $, $$ } from "../utils/dom.js";

export function setTool(tool) {
  state.tool = tool;
  $$(".tool[data-tool]").forEach((button) => button.classList.toggle("active", button.dataset.tool === tool));
  if (tool === "image") {
    // Picking an image is a one-shot action, not a mode.
    $("#imageInput").click();
    setTool("select");
  }
  if (tool === "table") $("#tableModal").classList.add("open");
}

export function initToolbar() {
  $$(".tool[data-tool]").forEach((button) => {
    button.addEventListener("click", () => setTool(button.dataset.tool));
  });
}
