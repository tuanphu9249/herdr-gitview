// The notes list's rows: where (file:lines) over the note's first line,
// with a delete button on the hovered or selected row.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { iconButton, noteLines, pathLabel } from "./chrome.js";
import { noteIsOn, noteTag } from "./model.js";
import { removeNotes } from "./shared.js";

export const NOTE_ROW = 44;

// ---- what the list does in it (v: the list's view) ---------------------

export function noteMove(v, delta) {
  const n = v.notes().length;
  if (!n) return;
  v.noteSel = Math.min(n - 1, Math.max(0, v.noteSel + delta));
  v.reveal(itemIndex(v.noteItems(), v.noteSel), { margin: 8 });
}

export function deleteNote(v, note) {
  if (note) v.dropNote(note);
}

// Plain notes: removed from the repo's notes in shared state.
export function removePlainNote(key, note) {
  removeNotes(key, [note.id]);
}

// ---- a review's notes (this fork) ----------------------------------------------------

export const HEADER_ROW = 26;
const CODE_LINE = 15;
const KIND_TITLE = { general: "General", note: "Notes", outdated: "Outdated" };

// The notes view's items: the notes of the list, with a header before each
// kind when the list has more than one (a lone group of notes has none; a
// lone Outdated group still says so). `notes`: reviewmode.js noteViews.
// Plain notes are items as they are.
export function noteItems(notes, review) {
  if (!review) return notes.map((note, i) => ({ note, i }));
  const kinds = new Set(notes.map((n) => n.kind));
  const out = [];
  let last = null;
  notes.forEach((note, i) => {
    if (note.kind !== last && (kinds.size > 1 || note.kind !== "note")) out.push({ header: KIND_TITLE[note.kind] });
    last = note.kind;
    out.push({ note, i });
  });
  return out;
}

// The place of note `i` among the items.
export const itemIndex = (items, i) => Math.max(0, items.findIndex((it) => it.note && it.i === i));

const codeLines = (n) => String(n.code ?? "").split("\n").slice(0, 4);

export function itemSize(item) {
  if (item.header) return HEADER_ROW;
  return item.note.kind === "outdated" ? NOTE_ROW + codeLines(item.note).length * CODE_LINE + 4 : NOTE_ROW;
}

// A review note's row: where it is ("General", or file:lines, with "removed"
// for a note on the old side), its first line; an outdated one also shows the
// code it was about.
function reviewRow(n, i, ctx) {
  const { t } = ctx;
  const on = i === ctx.selected;
  const tools = on || ctx.hover === n.id;
  const lines = n.start === n.end ? `${n.start}` : `${n.start}-${n.end}`;
  return v_flex()
    .id(`note-${n.id}`)
    .h(itemSize({ note: n }))
    .flex_none()
    .mx(6)
    .rounded(7)
    .cursor_pointer()
    .when(on, (e) => e.bg(ctx.focused ? t.selected : t.hover))
    .when(!on, (e) => e.hover((s) => s.bg(t.hover)))
    .on_hover((h, cx) => ctx.onHover(n, h, cx))
    .on_click((e, cx) => ctx.onClick(i, e, cx))
    .child(
      h_flex()
        .h(NOTE_ROW)
        .flex_none()
        .pl(10)
        .pr(4)
        .gap(6)
        .items_center()
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .gap(2)
            .child(n.kind === "general"
              ? div().text_size(12).text_color(t.accent).child("General")
              : h_flex().min_w(0).child(pathLabel(t, n.file, { size: 12, grow: false })).child(div().flex_none().text_size(12).text_color(t.accent).child(`:${lines}${n.side === "old" ? " (removed)" : ""}`)))
            .child(div().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(n.text.split("\n")[0] || " ")),
        )
        .when(tools, (e) => e.child(iconButton(t, `note-del-${n.id}`, "x", "Delete note (d)", (cx) => ctx.onDelete(n, cx)))),
    )
    .when(n.kind === "outdated", (e) =>
      e.child(
        v_flex().pl(10).pr(10).pb(4).font_family("JetBrains Mono").text_size(11).text_color(t.dim)
          .children(codeLines(n).map((l) => div().h(CODE_LINE).truncate().child(l || " "))),
      ),
    );
}

// One item of the notes view: a header, or a review note's row.
export function reviewItem(item, ctx) {
  if (item.header) return div().h(HEADER_ROW).flex_none().px(16).flex().items_center().text_size(11).font_semibold().text_color(ctx.t.dim).child(item.header);
  return reviewRow(item.note, item.i, ctx);
}

// The section a note was written in (notes from before `section`: by side).
const noteSection = (note) => note.section ?? (note.cached ? "staged" : "changes");

// The note's file in the diff pane, its cursor on the note: the commit or
// range it was written on, or the side it was written on, else (staged or
// unstaged since) wherever the file is now.
export function jumpToNote(v, note, cx) {
  if (!note || !v.work) return;
  if (note.kind) return v.jumpToReviewNote(note, cx);
  const line = note.end || note.start || null;
  // A note on a commit: that commit's files, the file at the lines.
  if (note.commit) return v.jumpToCommitNote(note, cx);
  // A note on the Committed section: its file there, if the list is still of
  // that base and HEAD (else the lines may not be where the note says).
  if (note.range) {
    const row = v.work.findFile(note.file, "committed");
    if (!row) return v.flash.set(`${note.file} is not in the committed files of this view (the Since view shows them)`);
    if (!noteIsOn(note, v.work.viewFor(row))) return v.flash.set("this note was written on other commits: the base or HEAD has moved since");
    return v.setMode("files", cx, { row, line });
  }
  const row = v.work.findFile(note.file, noteSection(note)) ?? v.work.findFile(note.file);
  if (!row) return v.flash.set(`${note.file} has no changes now`);
  v.setMode("files", cx, { row, line: note.end || note.start || null });
}

// ctx: {t, selected (index), hover (id), focused, onClick(i, event, cx), onHover, onDelete}
export function noteRow(n, i, ctx) {
  const { t } = ctx;
  const on = i === ctx.selected;
  const tools = on || ctx.hover === n.id;
  return h_flex()
    .id(`note-${n.id}`)
    .h(NOTE_ROW)
    .flex_none()
    .mx(6)
    .pl(10)
    .pr(4)
    .gap(6)
    .items_center()
    .rounded(7)
    .cursor_pointer()
    .when(on, (e) => e.bg(ctx.focused ? t.selected : t.hover))
    .when(!on, (e) => e.hover((s) => s.bg(t.hover)))
    .on_hover((h, cx) => ctx.onHover(n, h, cx))
    .on_click((e, cx) => ctx.onClick(i, e, cx))
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .gap(2)
        .child(
          h_flex().min_w(0)
            .child(pathLabel(t, n.file, { size: 12, grow: false }))
            .child(div().flex_none().text_size(12).text_color(t.accent).child(`:${noteLines(n)}`))
            // A note on a committed change: its commit (or base), so it is not taken for a working-tree one.
            .when(Boolean(noteTag(n)), (e) => e.child(div().flex_none().ml(6).text_size(11).text_color(t.dim).child(noteTag(n)))),
        )
        .child(div().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(n.text.split("\n")[0])),
    )
    .when(tools, (e) => e.child(iconButton(t, `note-del-${n.id}`, "x", "Delete note (d)", (cx) => ctx.onDelete(n, cx))));
}
