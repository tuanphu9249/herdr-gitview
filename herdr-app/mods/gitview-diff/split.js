// Where the border between the old and the new column of the side-by-side
// layout is: one number for the whole diff, the old column's share of the
// pane's width. Every row reads it (the rows are drawn one by one in a scroller,
// so there is no resizable element to carry it). Pure: main.js holds the number
// and the drag, diffview.js draws with the widths.

export const HALF = 0.5;
// Neither column goes below a quarter of the pane.
export const MIN_SHARE = 0.25;
export const MAX_SHARE = 1 - MIN_SHARE;
// What `<` and `>` move the border by (5% of the pane).
export const STEP = 0.05;

// The key name of `<` and `>`: an event names the key as printed on the cap, so
// they arrive as shift with `,` and `.` (modkit.js keyName does the same for `?`
// and `|`). Null for any other key; a keyboard that sends `<` itself needs no help.
export function splitKey(e) {
  const m = e.modifiers ?? {};
  if (!m.shift || m.platform || m.control || m.alt) return null;
  return e.key === "," ? "<" : e.key === "." ? ">" : null;
}

// A share a person or a stored value gave: a number between the limits, else half.
export function clampShare(share) {
  const n = typeof share === "number" ? share : NaN;
  if (!Number.isFinite(n)) return HALF;
  return Math.min(MAX_SHARE, Math.max(MIN_SHARE, Math.round(n * 1000) / 1000));
}

// `<` (dir -1) and `>` (dir 1): one step, on the grid of whole steps.
export function stepShare(share, dir) {
  return clampShare(Math.round((clampShare(share) + dir * STEP) / STEP) * STEP);
}

// A drag of the border by `dx` px (script px) from where it began at `share`,
// in a pane `width` px wide.
export function dragShare(share, dx, width) {
  if (!(width > 0) || !Number.isFinite(dx)) return clampShare(share);
  return clampShare(clampShare(share) + dx / width);
}

// The two columns' widths (px): the old one's, then the new one's.
export function columnWidths(width, share) {
  const left = Math.round(Math.max(0, width) * clampShare(share));
  return [left, Math.max(0, width) - left];
}
