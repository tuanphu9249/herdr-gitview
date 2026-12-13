// The file list's rows, in the stock Changes / Files panels' look (28 px
// rows, 7 px corners, `hover` / `selected`), with VS Code's row actions:
// stage +, unstage −, discard ↺ on the hovered or selected row, a folder or
// a whole section. Rows in, elements out; the view passes the handlers.

import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { opsFor } from "./actions.js";
import { icon, iconButton, letter, lineCounts, pathLabel } from "./chrome.js";
import { isFolderFile } from "./model.js";

export const ROW = 28;
const HEADER = 28;
const INDENT = 16;

export const rowSize = (row) => (row.kind === "header" ? HEADER : ROW);

const ACTION = {
  stage: { icon: "plus", tip: "Stage" },
  unstage: { icon: "minus", tip: "Unstage" },
  discard: { icon: "undo", tip: "Discard changes" },
};

// An untracked folder entry is staged whole; it is never discarded from the
// list (a folder of 20,000 files).
const opsOf = (row) => opsFor(row.section.id).filter((a) => !(a === "discard" && row.kind === "file" && isFolderFile(row.file)));

function actions(t, row, what, ctx) {
  return h_flex()
    .flex_none()
    .gap(1)
    .children(opsOf(row).map((a) => iconButton(t, `${a}-${row.key}`, ACTION[a].icon, ACTION[a].tip + what, (cx) => ctx.onAction(a, row, cx))));
}

// The viewed mark's place at a file row's right end: the check when it is on,
// an empty one on the hovered or selected row (a click sets it), nothing
// otherwise; always as wide, so a hover moves nothing.
function viewedMark(t, row, viewed, show, ctx) {
  const slot = div().w(18).flex_none().flex().items_center().justify_center();
  if (!viewed && !show) return slot;
  return slot.child(iconButton(t, `viewed-${row.key}`, viewed ? "circle-check" : "circle", viewed ? "Viewed: mark it not viewed (e)" : "Mark as viewed (e)", (cx) => ctx.onViewed(row, cx), { size: 18, active: viewed }));
}

// A header (a section's) folds on a click, as a folder does.
// ctx: {t, selected (the selected row's key), hover, focused, tree, inNvim(row), onClick(row, event, cx),
// onHover(row, hovered, cx), onAction(op, row, cx); `viewed(row)` (null: no viewed marks here) and
// onViewed(row, cx)}
export function renderRow(row, ctx) {
  const { t } = ctx;
  const on = row.key === ctx.selected;
  const hot = row.key === ctx.hover;
  const tools = (hot || on) && opsOf(row).length > 0;
  if (row.kind === "header") {
    return h_flex()
      .id(row.key)
      .h(HEADER)
      .flex_none()
      .pl(10)
      .pr(4)
      .gap(6)
      .items_center()
      .cursor_pointer()
      .on_hover((h, cx) => ctx.onHover(row, h, cx))
      // A click folds or unfolds the section; its buttons (iconButton) stop their clicks.
      .on_click((e, cx) => ctx.onClick(row, e, cx))
      .child(icon(`chevron-${row.folded ? "right" : "down"}`, 12, t.dim))
      .child(div().flex_1().min_w(0).truncate().text_size(11).font_semibold().text_color(t.muted).child(row.section.title.toUpperCase()))
      .child(div().flex_none().px(5).rounded(8).bg(t.raised).text_size(10.5).text_color(t.muted).child(String(row.section.files.length)))
      .when(hot && tools, (e) => e.child(actions(t, row, " all", ctx)));
  }
  const base = h_flex()
    .id(row.key)
    .h(ROW)
    .flex_none()
    .mx(6)
    .pl(8 + row.depth * INDENT)
    .pr(tools ? 3 : 8)
    .gap(8)
    .items_center()
    .rounded(7)
    .cursor_pointer()
    .when(on, (e) => e.bg(ctx.focused ? t.selected : t.hover))
    .when(!on, (e) => e.hover((s) => s.bg(t.hover)))
    .on_hover((h, cx) => ctx.onHover(row, h, cx))
    .on_click((e, cx) => ctx.onClick(row, e, cx));
  if (row.kind === "dir") {
    return base
      .child(icon(`chevron-${row.collapsed ? "right" : "down"}`, 12, t.dim))
      .child(icon("folder", 14, t.muted))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(row.name))
      .when(!tools, (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(String(row.count))))
      .when(tools, (e) => e.child(actions(t, row, " folder", ctx)));
  }
  const f = row.file;
  const marks = Boolean(ctx.viewed);
  const viewed = marks && ctx.viewed(row);
  // A viewed file is dimmed (its text; the row's own background stays).
  const dim = (e) => e.when(viewed, (x) => x.opacity(0.5));
  return base
    .when(ctx.tree, (e) => e.child(div().w(12).flex_none()))
    .child(dim(letter(t, f.letter)))
    .child(dim(pathLabel(t, f.path, { folder: !ctx.tree })))
    .when(Boolean(ctx.inNvim?.(row)), (e) => e.child(div().flex_none().px(5).rounded(5).border_1().border_color(t.border).text_size(10).text_color(t.muted).child("in nvim")))
    .when(!tools && isFolderFile(f), (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child("untracked folder")))
    .when(!tools && !isFolderFile(f), (e) => e.children(lineCounts(t, f.add, f.del).map(dim)))
    .when(tools, (e) => e.child(actions(t, row, "", ctx)))
    .when(marks, (e) => e.child(viewedMark(t, row, viewed, hot || on, ctx)));
}
