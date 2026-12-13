// The diff pane's Blame mode, drawn: every line of the file with a gutter on
// the left (the commit's short sha, author and age, once per run of lines of
// one commit), the line number, the line in its syntax colours, and the info
// line of the cursor's commit under them. Rows in, elements out; the pane
// passes the handlers.

import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { ROW, cursorTint, spans } from "./diffview.js";
import { gutterOf, infoOf } from "./blame.js";

const GUTTER = 218; // px: sha, author, age
export const INFO = 24; // px: the info line

// A faint wash of the text colour on every other run of lines: the runs read
// as bands.
const bandTint = (t) => `${String(t.foreground).slice(0, 7)}0b`;

// item: a blameRows() row. ctx: {t, commits, cursor, selection: [a, b] | null,
// focused, now, onDown(i, e, cx), onMove(i, cx)}
export function renderBlameRow(item, ctx) {
  const { t } = ctx;
  const band = item.band % 2 === 1 ? bandTint(t) : null;
  const cursor = item.i === ctx.cursor ? cursorTint(t, ctx.focused) : null;
  const selected = Boolean(ctx.selection) && item.i >= ctx.selection[0] && item.i <= ctx.selection[1];
  const g = item.first ? gutterOf(ctx.commits[item.c], ctx.now) : null;
  return h_flex()
    .id(`b${item.i}`)
    .relative()
    .w_full()
    .h(ROW)
    .flex_none()
    .overflow_hidden()
    .when(Boolean(band), (e) => e.bg(band))
    .when(selected, (e) => e.bg(t.selection))
    .when(Boolean(cursor), (e) =>
      e
        .child(div().absolute().inset_0().bg(cursor))
        .child(div().absolute().top_0().bottom_0().left_0().w(2).bg(ctx.focused ? t.accent : t.dim)))
    .on_mouse_down("left", (e, cx) => ctx.onDown(item.i, e, cx))
    .on_mouse_move((_e, cx) => ctx.onMove(item.i, cx))
    .child(gutter(g, t))
    .child(div().flex_none().w(48).pr(8).text_color(t.dim).child(String(item.n).padStart(5).replace(/ /g, " ")))
    .children(spans(item.s, null, { t, selected, cursor }));
}

// The run's first line carries the text; the others leave the place empty, so
// the band reads as one block.
function gutter(g, t) {
  const box = h_flex().flex_none().w(GUTTER).pl(10).pr(6).gap(8).overflow_hidden();
  if (!g) return box;
  if (g.note) return box.child(div().text_color(t.dim).child(g.note));
  return box
    .child(div().flex_none().text_color(t.accent).child(g.sha))
    .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(g.author))
    .child(div().flex_none().text_color(t.dim).child(g.age));
}

// The cursor's commit in full: sha, author, date, subject.
export function blameInfo(t, commit, now, { uiFont, before }) {
  return h_flex()
    .h(INFO)
    .flex_none()
    .px(14)
    .gap(8)
    .items_center()
    .border_t(1)
    .border_color(t.border)
    .font_family(uiFont)
    .text_size(11)
    .text_color(t.muted)
    .child(div().flex_1().min_w(0).truncate().child(infoOf(commit, now)))
    .children(before ? [div().flex_none().text_color(t.dim).child(before)] : []);
}
