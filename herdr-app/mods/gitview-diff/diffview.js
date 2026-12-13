// The diff, as herdr-gitview renders it for its TUI (syntax colors, red/green
// tints, word emphasis, folds, line numbers), plus the review notes as cards
// under the lines they're about and the note composer under a selection.
// Rows in, elements out; the pane passes the handlers.

import { div } from "gpui-kit";
import { h_flex, v_flex, Textarea } from "gpui-base";
import { iconButton, noteLines } from "./chrome.js";
import { noteTag } from "./model.js";
import { oldColumn } from "./sidebyside.js";
import { markSpans } from "./search.js";
import { lineCount, wrapRow } from "./wrap.js";
import { unzoom } from "./zoom.js";

export const ROW = 18;
const NOTE_LINE = 16;
export const COMPOSER = 104;

// Diff rows, note cards and the composer in display order. A card follows
// the last row of its range (new-side numbers; a committed note on removed
// lines, `side` "old": the old side's), a whole-file note goes first; the
// composer follows the selection's last row; a cut diff ends with {cut: rows}.
// `pairs`: the side-by-side rows (sidebyside.js pairRows) instead of the
// engine's: a card follows the display row whose side has its line, and
// the composer the one the selection ends on.
export function displayRows(diff, notes, composerAfter, pairs = null) {
  const out = [];
  // A review's note (this fork) names the engine row it follows (`at`: the
  // rows its code was found in); the others go by new-side line numbers.
  const pending = notes.filter((n) => n.end > 0 && n.at === undefined);
  const placed = notes.filter((n) => n.at !== undefined);
  for (const n of notes.filter((n) => n.end === 0)) out.push({ note: n });
  const items = pairs ?? diff.rows.map((row, index) => ({ row, index }));
  for (const item of items) {
    out.push(item);
    const here = (item.pair ? item.pair.right : item.row)?.n ?? null;
    const gone = item.pair ? item.pair.left : item.row;
    const removed = gone?.k === "del" ? gone.o ?? null : null;
    for (const n of pending) if (n.side === "old" ? n.end === removed : here !== null && n.end === here) out.push({ note: n });
    const rows = item.pair ? [item.li, item.ri] : [item.index];
    for (const n of placed.filter((n) => rows.includes(n.at))) out.push({ note: n });
    if (item.index === composerAfter) out.push({ composer: true });
  }
  // The engine sends 5 000 rows at most: say where it stopped.
  if (diff.truncated) out.push({ cut: diff.rows.length });
  return out;
}

// An item's height (px). `plan`: the wrap's columns in cells (wrap.js): {inline}
// or, side by side, {left, right}; null: every row is one line. A wrapped row
// is as many lines as its taller side needs.
export function rowSize(item, plan = null) {
  if (item.composer) return COMPOSER;
  if (!item.note) return plan && !item.cut ? ROW * rowLines(item, plan) : ROW;
  return 30 + NOTE_LINE * item.note.text.split("\n").length + 8;
}

const sideLines = (row, old, cols) => (row && row.k !== "fold" && row.s ? lineCount(old ? oldColumn(row) : row.s, cols) : 1);

function rowLines(item, plan) {
  if (item.pair) return Math.max(sideLines(item.pair.left, true, plan.left), sideLines(item.pair.right, false, plan.right));
  return sideLines(item.row, false, plan.inline);
}

// The engine's tint roles (`@ins`, …) and marker colors, in the app's theme:
// the diff follows any theme, light or dark.
function color(c, t) {
  switch (c) {
    case "red": return t.ansi1;
    case "green": return t.ansi2;
    case "@ins": return `${t.ansi2}26`;
    case "@del": return `${t.ansi1}26`;
    case "@ins_emph": return `${t.ansi2}5c`;
    case "@del_emph": return `${t.ansi1}5c`;
    // Search matches: the accent, weaker than the selection; the current one stronger.
    case "@find": return `${String(t.accent).slice(0, 7)}38`;
    case "@find_cur": return `${String(t.accent).slice(0, 7)}70`;
    case "@gutter": return t.dim;
    case "@fold": return t.raised;
    case "@fold_fg": return t.muted;
    default: return c;
  }
}

// ---- legible text on tinted rows -------------------------------------------
// The syntax colors are gitview's (One Dark / One Light) and the tints are
// the theme's own, so a dim color (a comment) can vanish on a green or red
// line in some themes. A span's color that doesn't reach MIN_CONTRAST on
// what's really behind it is lifted toward the theme's foreground just
// enough; colors that already read keep their hue.
const MIN_CONTRAST = 3.5;
const legible = new Map();

function rgba(hex) {
  const h = String(hex).replace("#", "");
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(h)) return null;
  const n = (i) => parseInt(h.slice(i, i + 2), 16);
  return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1];
}

// `top` (maybe translucent) over an opaque `under`.
function over(top, under) {
  const a = top[3];
  return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1);
}

function luminance(c) {
  const f = (x) => {
    x /= 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const hex = (c) => `#${c.slice(0, 3).map((x) => Math.round(x).toString(16).padStart(2, "0")).join("")}`;

// `fg` as drawn on the layers in `behind` (bottom first, over t.background).
function readable(fg, behind, t) {
  const key = `${fg}|${behind.join(",")}|${t.background}|${t.foreground}`;
  if (legible.has(key)) return legible.get(key);
  let out = fg;
  const f = rgba(fg), base = rgba(t.background), ink = rgba(t.foreground);
  if (f && base && ink) {
    const bg = behind.map(rgba).filter(Boolean).reduce((under, top) => over(top, under), base);
    let c = f;
    for (let step = 1; step <= 20 && contrast(c, bg) < MIN_CONTRAST; step++) c = [0, 1, 2].map((i) => f[i] + (ink[i] - f[i]) * step / 20).concat(1);
    out = c === f ? fg : hex(c);
  }
  legible.set(key, out);
  return out;
}

// An invisible probe: ten "0"s in the diff's font (inherited here). It
// reports one column's width in layout px (its measured width over ten);
// `report(col, cx)` is called again on a font, size or zoom change.
export function columnProbe(report) {
  return div().absolute().top_0().left_0().opacity(0).flex_none().child("0".repeat(10)).on_size_change((size, cx) => report(unzoom(size.width) / 10, cx));
}

// The columns a glyph draws in a monospace font: most are one, East Asian
// wide / full-width and emoji are two. A rough range test (no Unicode
// tables): enough to keep a line of them from being cut on the right.
function glyphColumns(cp) {
  const wide =
    (cp >= 0x1100 && cp <= 0x115f) || // Hangul Jamo
    cp === 0x2329 || cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0x303e) || // CJK radicals, Kangxi, punctuation
    (cp >= 0x3041 && cp <= 0x33ff) || // Hiragana..CJK symbols
    (cp >= 0x3400 && cp <= 0x4dbf) || // CJK Ext A
    (cp >= 0x4e00 && cp <= 0x9fff) || // CJK Unified
    (cp >= 0xa000 && cp <= 0xa4cf) || // Yi
    (cp >= 0xac00 && cp <= 0xd7a3) || // Hangul syllables
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK compatibility
    (cp >= 0xfe10 && cp <= 0xfe19) || // vertical forms
    (cp >= 0xfe30 && cp <= 0xfe6f) || // CJK compatibility forms
    (cp >= 0xff00 && cp <= 0xff60) || // full-width forms
    (cp >= 0xffe0 && cp <= 0xffe6) || // full-width signs
    (cp >= 0x1f300 && cp <= 0x1faff) || // emoji and pictographs
    (cp >= 0x20000 && cp <= 0x3fffd); // CJK Ext B and beyond
  return wide ? 2 : 1;
}

// The display columns of a string: each code point's glyph columns summed.
export function displayColumns(text) {
  let n = 0;
  for (const ch of text) n += glyphColumns(ch.codePointAt(0));
  return n;
}

// The widest row in display columns (its spans' text summed): what the
// sideways range is built from, straight from the data (tabs reach the
// spans already expanded to spaces, so a code-point count is exact for
// them). Folds and empty rows count 0.
export function widestColumns(rows) {
  let max = 0;
  for (const row of rows) {
    let cols = 0;
    for (const [text] of row.s ?? []) cols += displayColumns(text);
    if (cols > max) max = cols;
  }
  return max;
}

// ctx: {t, cursor, selection: [a, b] | null, focused, composer (TextareaState),
// pending (the note being written), onDown(index, event, cx), onMove(index, cx),
// onDeleteNote(note, cx); this fork: wrap (the plan of rowSize, null: no wrap),
// search ({byRow, cur}: the matches to mark, search.js), split ({left, right}:
// the two columns' widths in px) and onSplitDown(event, cx); offsetX: the
// sideways offset px while long lines are cut and scroll sideways (main.js
// sidewaysOn), null otherwise}
export function renderRow(item, ctx) {
  const { t } = ctx;
  if (item.note) return noteCard(item.note, ctx);
  if (item.composer) return composer(ctx);
  if (item.cut) return div().h(ROW).flex_none().px(14).text_color(t.dim).child(`diff cut at ${String(item.cut).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} lines`);
  const { row, index } = item;
  const selected = ctx.selection && index >= ctx.selection[0] && index <= ctx.selection[1];
  const cursor = index === ctx.cursor ? cursorTint(t, ctx.focused) : null;
  if (item.pair) return pairRow(item, { ...ctx, selected, cursor });
  // (A fold is one line, as rowSize says.)
  const lines = row.k === "fold" ? [row.s] : wrapRow(marked(row.s, index, ctx), ctx.wrap?.inline ?? 0);
  const offset = ctx.offsetX ?? null;
  return h_flex()
    .id(`d${index}`)
    .relative()
    .w_full()
    .h(ROW * lines.length)
    .flex_none()
    .overflow_hidden()
    .when(row.k === "fold", (e) => e.cursor_pointer())
    .when(Boolean(row.bg), (e) => e.bg(color(row.bg, t)))
    .when(selected, (e) => e.bg(t.selection))
    // The cursor: a faint wash of the text colour over the whole row (on top
    // of a green or red row too) and a 2 px bar, both laid over the row so
    // nothing moves. Painted before the text, so the text stays on top. The
    // row tint, selection and bar stay in the visible width; only the text
    // moves sideways.
    .when(Boolean(cursor), (e) =>
      e
        .child(div().absolute().inset_0().bg(cursor))
        .child(div().absolute().top_0().bottom_0().left_0().w(2).bg(ctx.focused ? t.accent : t.dim)))
    .on_mouse_down("left", (e, cx) => ctx.onDown(index, e, cx))
    .on_mouse_move((_e, cx) => ctx.onMove(index, cx))
    // While long lines are cut and scroll sideways, the text sits in a layer
    // pushed left by the sideways offset, so the tail of a line wider than the
    // pane comes into view; the row clips it. Note cards and the composer
    // aren't in this layer, so they keep the pane's width. (Wrapped, the text
    // fits and stays in the row.)
    .children(
      offset === null
        ? lineEls(lines, row.bg, { t, selected, cursor })
        : [h_flex().absolute().top_0().bottom_0().left(-offset).items_center().children(lineEls(lines, row.bg, { t, selected, cursor }))],
    );
}

// The row's spans with the search's matches marked (the same spans when none).
function marked(list, index, ctx) {
  const hits = ctx.search?.byRow.get(index);
  return hits ? markSpans(list, hits, ctx.search.cur) : list;
}

// A row's lines (wrap.js wrapRow) as elements: one line is the spans as they
// are; more are stacked, each ROW high (the continuation lines start with a
// blank as wide as the gutter).
function lineEls(lines, rowBg, sctx) {
  if (lines.length === 1) return spans(lines[0], rowBg, sctx);
  return [v_flex().flex_1().min_w(0).children(lines.map((l) => h_flex().h(ROW).flex_none().children(spans(l, rowBg, sctx))))];
}

// One row's spans as boxes, each in the colours it is drawn in: a span tinted
// like its row is painted once (twice would stack the translucent tint), and
// a colour too dim on what's behind it is lifted (readable).
export function spans(list, rowBg, { t, selected, cursor }) {
  return list.map(([text, fg, bg]) => {
    // (A search match shows on a selected row too.)
    const own = Boolean(bg) && ((!selected && bg !== rowBg) || bg === "@find" || bg === "@find_cur");
    const behind = [selected ? t.selection : rowBg && color(rowBg, t), cursor, own && color(bg, t)].filter(Boolean);
    const span = div().flex_none().child(text.replace(/ /g, "\u00a0"));
    return span.when(Boolean(fg), (e) => e.text_color(readable(color(fg, t), behind, t))).when(own, (e) => e.bg(color(bg, t)));
  });
}

// A side-by-side row: the old column and the new one, each clipped at its own
// edge (a long line wraps in its column: the taller side sets the row's height).
// The cursor's wash and bar and the selection run across both. `ctx.split`
// gives the old column's width; the border of the two is a handle that a drag
// moves (main.js).
function pairRow(item, ctx) {
  const { t, selected, cursor } = ctx;
  const { index, pair } = item;
  const lines = (row, old, cols, at) => (row ? wrapRow(marked(old ? oldColumn(row) : row.s, at, ctx), cols) : null);
  const left = lines(pair.left, true, ctx.wrap?.left ?? 0, item.li);
  const right = lines(pair.right, false, ctx.wrap?.right ?? 0, item.ri);
  const height = ROW * Math.max(1, left?.length ?? 1, right?.length ?? 1);
  const column = (row, old, shown) =>
    div()
      .relative()
      .flex()
      .min_w(0)
      .h(height)
      .overflow_hidden()
      .when(old && Boolean(ctx.split), (e) => e.flex_none().w(ctx.split.left))
      .when(!old || !ctx.split, (e) => e.flex_1())
      .when(!old, (e) => e.border_l(1).border_color(t.border))
      .when(!row, (e) => e.bg(`${String(t.foreground).slice(0, 7)}0a`))
      .when(Boolean(row?.bg), (e) => e.bg(color(row.bg, t)))
      .when(selected, (e) => e.bg(t.selection))
      .children(row ? lineEls(shown, row.bg, ctx) : []);
  return h_flex()
    .id(`d${index}`)
    .relative()
    .w_full()
    .h(height)
    .flex_none()
    .overflow_hidden()
    .child(column(pair.left, true, left))
    .child(column(pair.right, false, right))
    .when(Boolean(cursor), (e) =>
      e
        .child(div().absolute().inset_0().bg(cursor))
        .child(div().absolute().top_0().bottom_0().left_0().w(2).bg(ctx.focused ? t.accent : t.dim)))
    .when(Boolean(ctx.split && ctx.onSplitDown), (e) =>
      e.child(
        div()
          .id(`split${index}`)
          .absolute()
          .top_0()
          .bottom_0()
          .left(ctx.split.left - 3)
          .w(7)
          .cursor_col_resize()
          .on_mouse_down("left", (ev, cx) => {
            cx.stop_propagation();
            ctx.onSplitDown(ev, cx);
          }),
      ),
    )
    .on_mouse_down("left", (e, cx) => ctx.onDown(index, e, cx))
    .on_mouse_move((_e, cx) => ctx.onMove(index, cx));
}

// The cursor row's wash: the theme's text colour at 10% (6% when the pane
// isn't focused), lighter on a dark theme and darker on a light one.
export function cursorTint(t, focused) {
  return `${String(t.foreground).slice(0, 7)}${focused ? "1a" : "0f"}`;
}

function noteCard(note, ctx) {
  const { t } = ctx;
  return v_flex()
    .id(`note-${note.id}`)
    .w_full()
    .flex_none()
    .py(4)
    .pl(44)
    .pr(10)
    .font_family(ctx.uiFont)
    .child(
      v_flex()
        .rounded(8)
        .border_1()
        .border_color(t.accent)
        .bg(t.raised)
        .pl(10)
        .pr(4)
        .py(4)
        .child(
          h_flex()
            .h(20)
            .items_center()
            .child(div().flex_1().text_size(11).text_color(t.accent).child(`note · ${noteLines(note, true)}${note.side === "old" ? " (removed)" : ""}`))
            .child(iconButton(t, `note-x-${note.id}`, "x", "Delete note", (cx) => ctx.onDeleteNote(note, cx), { size: 18 })),
        )
        .children(note.text.split("\n").map((l) => div().h(NOTE_LINE).text_size(12).text_color(t.foreground).truncate().child(l || " "))),
    );
}

function composer(ctx) {
  const { t } = ctx;
  return v_flex()
    .id("gitview-composer")
    .w_full()
    .h(COMPOSER)
    .flex_none()
    .py(4)
    .pl(44)
    .pr(10)
    .font_family(ctx.uiFont)
    .child(
      v_flex()
        .rounded(8)
        .border_1()
        .border_color(t.accent)
        .bg(t.surface)
        .px(10)
        .py(6)
        .gap(4)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(div().text_size(11).text_color(t.accent).truncate().child(`new note · ${noteLines(ctx.pending, true)}${noteTag(ctx.pending) ? ` · ${noteTag(ctx.pending)}` : ""}${ctx.pending.quote ? ` · “${ctx.pending.quote.replace(/\s+/g, " ").slice(0, 60)}”` : ""} · enter saves · esc cancels`))
        .child(Textarea.new(ctx.composer).h(52).text_size(12).text_color(t.foreground)),
    );
}

// The selection's anchor for a note: new-side numbers of the rows in
// [a, b], and the TUI's snippet (marker + text, at most 40 lines).
export function noteRange(diff, a, b) {
  return noteRangeOf(diff, Array.from({ length: Math.max(0, b - a + 1) }, (_, k) => a + k));
}

// The same for the engine rows at these indexes (side by side: the rows of
// the display rows selected).
export function noteRangeOf(diff, indexes) {
  const nums = [];
  let snippet = "";
  for (const i of indexes) {
    const r = diff.rows[i];
    if (!r || r.k === "fold") continue;
    nums.push(r.n ?? r.o ?? 0);
    if (r.m && snippet.split("\n").length <= 40) snippet += `${r.m}\n`;
  }
  const real = nums.filter((n) => n > 0);
  if (!real.length) return null;
  return { start: Math.min(...real), end: Math.max(...real), snippet };
}

// The side the numbers of the rows at these indexes are of (a committed note
// keeps it): "old" when every numbered row is a removed one, else "new".
export function noteSideOf(diff, indexes) {
  const rows = indexes.map((i) => diff.rows[i]).filter((r) => r && r.k !== "fold" && (r.n ?? r.o ?? 0) > 0);
  return rows.length && rows.every((r) => r.k === "del") ? "old" : "new";
}
