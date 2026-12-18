/** The tool rail on the left. Text and Erase are placement modes; Image and Table are one-shot actions. */

import { state } from "../state.js";
import { $, $$ } from "../utils/dom.js";
import { toast } from "./toast.js";

const PLACEMENT_TOOLS = ["text", "whiteout"];

/** Tools that place a new object where the page is clicked next. */
export const isPlacementTool = (tool) => PLACEMENT_TOOLS.includes(tool);

export function setTool(tool) {
  state.tool = tool;
  $$(".tool[data-tool]").forEach((button) => {
    const active = button.dataset.tool === tool;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  // While placing, clicks go to the page itself even where existing content is.
  $("#pages").classList.toggle("placing", isPlacementTool(tool));
}

/**
 * @param {{ image: () => void, table: () => void }} actions handlers for the one-shot tool buttons
 */
export function initToolbar(actions) {
  $$(".tool[data-tool]").forEach((button) => {
    button.addEventListener("click", () => {
      if (!state.pdfDoc) {
        toast("Open a PDF first");
        return;
      }
      const tool = button.dataset.tool;
      if (actions[tool]) actions[tool]();
      else setTool(tool);
    });
  });
}
