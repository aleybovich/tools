/** Colour conversion helpers, including PDF.js operator-argument decoding. */

import { clamp } from "../../lib/geometry.js";

export function colorDistance(first, second) {
  return Math.hypot(first[0] - second[0], first[1] - second[1], first[2] - second[2]);
}

export function rgbHex(red, green, blue) {
  return `#${[red, green, blue].map((value) => clamp(Math.round(value), 0, 255).toString(16).padStart(2, "0")).join("")}`;
}

export function operatorRgb(args) {
  const first = args?.[0];
  if (typeof first === "string" && /^#[0-9a-f]{6}$/i.test(first)) return first.toLowerCase();
  const values = Array.isArray(first) || ArrayBuffer.isView(first) ? [...first] : [...(args || [])];
  if (values.length < 3 || values.slice(0, 3).some((value) => !Number.isFinite(value))) return null;
  const multiplier = values.slice(0, 3).every((value) => value <= 1) ? 255 : 1;
  return rgbHex(values[0] * multiplier, values[1] * multiplier, values[2] * multiplier);
}

export function operatorGray(args) {
  const value = Array.isArray(args?.[0]) ? args[0][0] : args?.[0];
  if (!Number.isFinite(value)) return null;
  const gray = value <= 1 ? value * 255 : value;
  return rgbHex(gray, gray, gray);
}

export function operatorCmyk(args) {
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
