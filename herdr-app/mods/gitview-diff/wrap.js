// Long lines of the diff pane, wrapped: the arithmetic only (no elements, no
// app modules), so the tests run it on plain data and the scroller can be
// given a row's real height before the row is drawn.
//
// The pane draws in a monospace font at TEXT_SIZE, so a line is a count of
// cells: a character is one cell, a wide character (CJK, emoji) two, a
// combining mark none. The app has no text measuring call, so one cell is
// CELL px: the advance of the fonts the pane uses (JetBrains Mono, Geist Mono
// and Maple Mono all have 0.6 em) with 2% in reserve, so that a font at 0.61 em
// still loses no text. The pane's width is the only other input.
//
// A row's spans are the engine's: [text, colour, background]; the gutter (the
// bar of a changed row and the line number) is its leading spans up to the one
// coloured "@gutter". Wrapping breaks at the column, never in the gutter: every
// line holds the same number of content cells, and a continuation line starts
// with a blank as wide as the gutter.

export const TEXT_SIZE = 12;
const EM = 0.6;
export const CELL = TEXT_SIZE * EM * 1.02;
// Kept free at the column's right edge: the scroller's thumb (7 px), the border
// of the right column and the rounding of the layout.
export const PAD = 10;
// A column with less content room than this (a very narrow pane) is not
// wrapped: one line character per line is no better than a clipped one.
export const MIN_CONTENT = 4;
// A tab is four cells. (The engine writes tabs as spaces, so this is a guard.)
const TAB = 4;
// The most lines of text one row shows. Past it the row ends with one more
// line, `… (N more characters)`, so a minified file's one line of 100,000
// characters is 21 lines, not thousands.
export const MAX_LINES = 20;
const NBSP = "\u00a0";

// How many cells fit in a column `px` wide (script px); 0 when it is not known.
export function cellsIn(px) {
  return Number.isFinite(px) && px > PAD ? Math.floor((px - PAD) / CELL) : 0;
}

// The cells a character takes: its code point's.
export function cellWidth(cp) {
  if (cp === 9) return TAB;
  if (cp < 0x300) return 1;
  if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0x20d0 && cp <= 0x20ff) || (cp >= 0xfe00 && cp <= 0xfe0f) || cp === 0xfeff) return 0;
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) ||
    (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) return 2;
  return 1;
}

const PLAIN = /^[\x20-\x7e]*$/;

export function textCells(text) {
  if (PLAIN.test(text)) return text.length;
  let n = 0;
  for (const ch of text) n += cellWidth(ch.codePointAt(0));
  return n;
}

// What a row's spans are made of, once per spans array: how many lead (the
// gutter), their cells, and the cells of the content after them.
const shapes = new WeakMap();
export function shapeOf(spans) {
  let s = shapes.get(spans);
  if (!s) {
    const at = spans.findIndex((span) => span[1] === "@gutter");
    const head = at < 0 ? 0 : at + 1;
    s = { head, gutter: 0, cells: 0 };
    for (let i = 0; i < spans.length; i++) {
      const n = textCells(spans[i][0]);
      if (i < head) s.gutter += n;
      else s.cells += n;
    }
    shapes.set(spans, s);
  }
  return s;
}

// The row's content cells per line in a column of `cols` cells, 0 when it is
// not wrapped (the column is unknown or too narrow).
const contentOf = (spans, cols) => {
  const content = cols - shapeOf(spans).gutter;
  return cols > 0 && content >= MIN_CONTENT ? content : 0;
};

// How many lines the row takes in a column of `cols` cells (gutter included).
export function lineCount(spans, cols) {
  const content = contentOf(spans, cols);
  if (!content || shapeOf(spans).cells <= content) return 1;
  return wrapRow(spans, cols).length;
}

// The row's lines: each a list of spans, the first with the gutter, the others
// with a blank in its place. A row that fits (or a column that is not known)
// is one line, the spans as they were. Past MAX_LINES the last line says how
// many characters are left out. Made once per spans array and width.
const made = new WeakMap();
export function wrapRow(spans, cols) {
  const content = contentOf(spans, cols);
  const shape = shapeOf(spans);
  if (!content || shape.cells <= content) return [spans];
  const hit = made.get(spans);
  if (hit?.cols === cols) return hit.lines;
  const indent = shape.gutter ? [[NBSP.repeat(shape.gutter), null, null]] : [];
  const lines = [];
  let line = spans.slice(0, shape.head);
  let used = 0;
  let cut = null; // the characters not shown
  walk: for (let i = shape.head; i < spans.length; i++) {
    const [text, fg, bg] = spans[i];
    let piece = "";
    let at = 0; // where `ch` starts in `text`
    for (const ch of text) {
      const start = at;
      at += ch.length;
      const w = cellWidth(ch.codePointAt(0));
      if (used + w > content && used > 0) {
        if (piece) line.push([piece, fg, bg]);
        lines.push(line);
        if (lines.length === MAX_LINES) {
          cut = leftOver(spans, i, start);
          break walk;
        }
        line = indent.slice();
        piece = "";
        used = 0;
      }
      piece += ch === "\t" ? " ".repeat(TAB) : ch;
      used += w;
    }
    if (piece) line.push([piece, fg, bg]);
  }
  if (cut === null) lines.push(line);
  else lines.push([...indent, [markText(cut, content), "@fold_fg", null]]);
  made.set(spans, { cols, lines });
  return lines;
}

// The characters from `start` of span `i` on: the rest of that span and every
// span after it.
function leftOver(spans, i, start) {
  let n = 0;
  for (const _ of spans[i][0].slice(start)) n++;
  for (let j = i + 1; j < spans.length; j++) for (const _ of spans[j][0]) n++;
  return n;
}

// How many rows a page moves from the item at `at`, up (`dir` -1) or down:
// the rows (`isRow(i)`; the cards between them count only by their height)
// whose heights fit in `room` px. At least one, so a page always moves.
export function pageRows(sizes, isRow, at, dir, room) {
  let used = 0;
  let rows = 0;
  for (let i = at + dir; i >= 0 && i < sizes.length; i += dir) {
    used += sizes[i];
    if (used > room) break;
    if (isRow(i)) rows++;
  }
  return Math.max(1, rows);
}

// "… (N more characters)", shortened when the column is too narrow for it.
export function markText(n, content = Infinity) {
  for (const text of [`… (${n} more characters)`, `… (${n} more)`]) if (text.length <= content) return text;
  return "…";
}
