// The fixed parts of both gitview mods, in one look: icon buttons, pills,
// the spinner, a path (folder dim, name bright), the headers (the list's
// views and the diff pane's), the commit row and the footer. Pure render
// functions; the views pass the handlers. Shared (linked; install copies it).

import { div, svg } from "gpui-kit";
import { h_flex, Textarea } from "gpui-base";
import { LETTER_COLOR } from "./model.js";

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const ICONS = "mods/gitview/icons";
const HEADER_H = 42;

// A square icon button (default 22 px) with a tooltip. `onPress(cx)`;
// `active`: a switch that is on (raised, in the accent colour).
export function iconButton(t, id, icon, tip, onPress, { size = 22, active = false } = {}) {
  return div()
    .id(id)
    .size(size)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(6)
    .cursor_pointer()
    .when(active, (e) => e.bg(t.raised).text_color(t.accent))
    .when(!active, (e) => e.text_color(t.muted))
    .hover((s) => s.bg(t.raised).text_color(active ? t.accent : t.foreground))
    .tooltip(tip)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => {
      cx.stop_propagation();
      onPress(cx);
    })
    .child(svg(`${ICONS}/${icon}.svg`).size(Math.round(size * 0.62)));
}

export const icon = (name, size, color) => svg(`${ICONS}/${name}.svg`).size(size).flex_none().text_color(color);

// "+A −D" in the stats' colours, a zero side left out (v1's rule).
export function lineCounts(t, add, del) {
  const n = (text, color) => div().flex_none().text_size(11).text_color(color).child(text);
  return [add > 0 ? n(`+${add}`, t.ansi2) : null, del > 0 ? n(`−${del}`, t.ansi1) : null].filter(Boolean);
}

export function pill(t, text, { accent = false, id, onPress } = {}) {
  const p = div()
    .flex_none()
    .px(6)
    .py(1)
    .rounded(5)
    .text_size(10.5)
    .when(accent, (e) => e.bg(t.accent).text_color(t.accent_foreground))
    .when(!accent, (e) => e.border_1().border_color(t.border).text_color(t.muted))
    .child(text);
  return onPress ? p.id(id).cursor_pointer().on_click((_e, cx) => onPress(cx)) : p;
}

// The spinner's place is always there (10 px): showing it moves nothing.
export const spinner = (t, on = true) =>
  on ? div().flex_none().w(10).text_color(t.dim).frames(SPINNER, 90).child(SPINNER[0]) : div().flex_none().w(10);

// "folder/" in dim, then the name: the folder gives way first, then the
// name, both ending in "…". `folder: false` shows the name only; `grow:
// false` takes only the width it needs (something follows it).
export function pathLabel(t, path, { folder = true, bold = false, size, grow = true } = {}) {
  // An untracked folder's path ends in "/": its name keeps it.
  const dir = path.endsWith("/");
  const parts = (dir ? path.slice(0, -1) : path).split("/");
  const name = parts.pop() + (dir ? "/" : "");
  return h_flex()
    .when(grow, (e) => e.flex_1())
    .when(!grow, (e) => e.flex_shrink(1))
    .min_w(0)
    .overflow_hidden()
    .when(Boolean(size), (e) => e.text_size(size))
    .when(folder && parts.length > 0, (e) => e.child(div().flex_shrink(100).min_w(0).truncate().text_color(t.dim).child(`${parts.join("/")}/`)))
    .child(div().flex_shrink(1).min_w(24).truncate().text_color(t.foreground).when(bold, (e) => e.font_semibold()).child(name));
}

// Where a note is: "4-5", "4", "whole file"; `words`: "lines 4-5", "line 4".
export function noteLines(n, words = false) {
  if (n.end === 0) return "whole file";
  const one = n.start === n.end;
  const nums = one ? `${n.start}` : `${n.start}-${n.end}`;
  return words ? `${one ? "line" : "lines"} ${nums}` : nums;
}

export const letter = (t, l, size = 11) =>
  div().w(14).flex_none().text_size(size).font_semibold().text_color(t[LETTER_COLOR[l]] ?? t.muted).child(l ?? "");

function bar(t) {
  return h_flex().h(HEADER_H).flex_none().pl(14).pr(8).gap(8).items_center().border_b(1).border_color(t.border);
}

// The changed files: {status, files, notes, loading, wide, control, tree, filter, onClearFilter,
// onNotes, onTree, onLog}.
// `control`: the view switch and the base picker (viewbar.js), in front of the branch.
// `filter`: the typed filter, shown as a pill (a click clears it) while there is one.
export function filesHeader(t, h) {
  const s = h.status;
  return bar(t)
    .child(h.control ?? div().flex_none().font_semibold().child(s ? "changes" : "gitview"))
    .child(
      h_flex()
        .flex_1()
        .min_w(0)
        .gap(4)
        .items_center()
        .when(Boolean(s?.branch), (e) => e.child(icon("branch", 12, t.dim)).child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(s.branch))),
    )
    .when(h.notes > 0, (e) => e.child(pill(t, `${h.notes} note${h.notes > 1 ? "s" : ""}`, { accent: true, id: "gitview-notes-pill", onPress: h.onNotes })))
    .children(lineCounts(t, h.add, h.del))
    .when(Boolean(h.filter), (e) => e.child(pill(t, `/ ${h.filter.length > 12 ? `${h.filter.slice(0, 11)}…` : h.filter}`, { accent: true, id: "gitview-filter-pill", onPress: h.onClearFilter })))
    .child(pill(t, `${h.files} file${h.files === 1 ? "" : "s"}`))
    .child(spinner(t, h.loading))
    .when(h.wide, (e) =>
      e
        .child(iconButton(t, "gitview-tree", h.tree ? "list" : "list-tree", h.tree ? "Show as list (t)" : "Show as tree (t)", h.onTree))
        .child(iconButton(t, "gitview-log", "history", "History (l)", h.onLog)),
    );
}

// History, a commit, notes: ← title, detail, a pill (or `pills`: [{text, id,
// onPress, accent}]), send.
export function subHeader(t, h) {
  return bar(t)
    .pl(6)
    .child(iconButton(t, "gitview-back", "arrow-left", "Back (esc)", h.onBack, { size: 24 }))
    .child(div().flex_none().font_semibold().child(h.title))
    .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(h.detail ?? ""))
    .children(lineCounts(t, h.add, h.del))
    .when(Boolean(h.pill), (e) => e.child(pill(t, h.pill, { id: "gitview-sub-pill", onPress: h.onPill })))
    .children((h.pills ?? []).map((p) => pill(t, p.text, { id: p.id, onPress: p.onPress, accent: p.accent })))
    .child(spinner(t, h.loading))
    .when(Boolean(h.onSend), (e) => e.child(iconButton(t, "gitview-send", "send", "Send to an agent (p)", h.onSend)));
}

// What the diff pane can show of a file, the shown one raised: Diff, Preview
// (markdown, images, SVGs), Blame. `options`: [{id, label, icon}];
// `onPick(id, cx)`; `compact`: icons instead of the words.
function segmented(t, { options, current, onPick, compact }) {
  const seg = (o) =>
    div()
      .id(`gitview-show-${o.id}`)
      .px(compact ? 4 : 7)
      .h(20)
      .flex()
      .items_center()
      .rounded(5)
      .text_size(11)
      .cursor_pointer()
      .when(o.id === current, (e) => e.bg(t.raised).text_color(t.foreground))
      .when(o.id !== current, (e) => e.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => onPick(o.id, cx))
      .child(compact ? icon(o.icon, 13, o.id === current ? t.foreground : t.muted) : o.label);
  return h_flex()
    .flex_none()
    .p(1)
    .gap(1)
    .rounded(6)
    .border_1()
    .border_color(t.border)
    .tooltip(`${options.map((o) => o.label).join(" or ")} (m)`)
    .children(options.map(seg));
}

// The diff pane's: the file, its change, the scope tag, the switches (`toggles`:
// [{id, icon, tip, on, onPress}]: side by side, whitespace; `tags`: what is on, in
// words), the choice of what to show (`modes`: {options, current, onPick,
// compact}, for a file with more than Diff), ×. `view` null: "Diff". `onClose`
// null hides ×. The switches are of the diff: they show in Diff only.
// `action` ({id, label, tip, onPress(cx)}): a button that shows only while it
// applies (the Preview's "Note", this fork).
export function diffHeader(t, view, { loading, onClose, modes, rich, toggles = [], tags = [], action = null }) {
  // `rich` ({preview, onPick(preview, cx), compact}): the pane that only knows
  // Diff and Preview.
  if (!modes && rich) {
    modes = {
      options: [{ id: "diff", label: "Diff", icon: "diff" }, { id: "preview", label: "Preview", icon: "eye" }],
      current: rich.preview ? "preview" : "diff",
      onPick: (id, cx) => rich.onPick(id === "preview", cx),
      compact: rich.compact,
    };
  }
  return bar(t)
    .when(!view, (e) => e.child(div().flex_1().font_semibold().text_color(t.muted).child("Diff")))
    .when(Boolean(view), (e) =>
      e
        .child(letter(t, view.letter, 12))
        .child(pathLabel(t, view.path, { bold: true }))
        .children(lineCounts(t, view.add, view.del))
        .child(pill(t, view.scope))
        .children(tags.map((tag) => pill(t, tag, { accent: true }))),
    )
    .when(Boolean(view && (!modes || modes.current === "diff")), (e) => e.children(toggles.map((g) => iconButton(t, g.id, g.icon, g.tip, g.onPress, { active: g.on }))))
    .when(Boolean(view && action), (e) => e.child(pill(t, action.label, { accent: true, id: action.id, onPress: action.onPress }).tooltip(action.tip)))
    .when(Boolean(view && modes), (e) => e.child(segmented(t, modes)))
    .child(spinner(t, loading))
    .when(Boolean(onClose), (e) => e.child(iconButton(t, "gitview-diff-close", "x", "Close the diff", onClose)));
}

// The stock Changes panel's commit row: enter commits the staged changes,
// or everything when nothing is staged.
// `narrow`: the button just says "Commit" (the message gets the room).
export function commitBox(t, state, typing, staged, busy, onCommit, narrow = false) {
  const ready = Boolean(state.value().trim()) && !busy;
  return h_flex()
    .flex_none()
    .items_end()
    .p(10)
    .gap(8)
    .border_t(1)
    .border_color(t.border)
    .child(
      div()
        .id("gitview-commit-message")
        .flex_1()
        .min_w(0)
        .min_h(32)
        .px(10)
        .py(7)
        .flex()
        .items_center()
        .rounded(8)
        .border_1()
        .border_color(typing ? t.accent : t.border)
        .cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(Textarea.new(state).w_full().text_size(12).text_color(t.foreground)),
    )
    .child(
      div()
        .id("gitview-commit")
        .h(32)
        .px(12)
        .flex_none()
        .when(ready, (e) => e.cursor_pointer())
        .on_click((_e, cx) => onCommit(cx))
        .flex()
        .items_center()
        .rounded(8)
        .bg(ready ? t.solid : t.raised)
        .text_color(ready ? t.solid_foreground : t.dim)
        .text_size(12)
        .child(busy ? "Committing…" : narrow ? "Commit" : staged ? "Commit staged" : "Commit all"),
    );
}

// ---- keys ---------------------------------------------------------------------

const SYMBOL = {
  enter: "⏎", escape: "esc", tab: "⇥", up: "↑", down: "↓", left: "←", right: "→",
  space: "␣", pageup: "PgUp", pagedown: "PgDn", home: "Home", end: "End",
};
const capText = (k) => SYMBOL[k] ?? k;
const MONO = "JetBrains Mono";
// Letters in the mono font; the symbols (⏎ ↑ ←) read better in the UI's.
const symbolic = (k) => k.length > 1 && capText(k).length === 1;

// One key as a keycap: a small rounded box, the key in the mono font.
export function keycap(t, k, { size = 10.5 } = {}) {
  return div()
    .flex_none()
    .min_w(16)
    .h(16)
    .px(4)
    .flex()
    .items_center()
    .justify_center()
    .rounded(4)
    .border_1()
    .border_color(t.border)
    .bg(t.raised)
    .when(!symbolic(k), (e) => e.font_family(MONO))
    .text_size(symbolic(k) ? size + 1 : size)
    .text_color(t.foreground)
    .child(capText(k));
}

// A key table entry's keycaps then its label.
function keyChip(t, entry) {
  return h_flex()
    .flex_none()
    .gap(4)
    .items_center()
    .child(h_flex().flex_none().gap(2).children(entry.caps.map((k) => keycap(t, k))))
    .child(div().flex_none().text_size(11).text_color(t.dim).child(entry.label));
}

// About how wide a chip draws (mono ~6.4 px, labels ~6 px a character).
const chipWidth = (e) => e.caps.reduce((w, k) => w + Math.max(16, capText(k).length * 6.4 + 10) + 2, 0) + 4 + e.label.length * 6;

// The footer: a message (`flash`) for a moment, else the most useful keys
// of the view as keycaps, as many as fit `width`; always a `?` keycap at the
// right edge that opens every key (`onKeys(cx)`).
export function footer(t, { flash, chips = [], width = 0, onKeys, id = "gitview-keys-button" }) {
  let room = (width || 300) - 28 - 30;
  const shown = [];
  for (const c of chips) {
    const w = chipWidth(c) + 12;
    if (w > room) break;
    room -= w;
    shown.push(c);
  }
  return h_flex()
    .h(28)
    .flex_none()
    .px(14)
    .gap(12)
    .items_center()
    .border_t(1)
    .border_color(t.border)
    .text_size(11)
    .child(
      flash
        ? div().flex_1().min_w(0).truncate().text_color(t.blocked).child(flash)
        : h_flex().flex_1().min_w(0).gap(12).overflow_hidden().children(shown.map((c) => keyChip(t, c))),
    )
    .child(
      div()
        .id(id)
        .flex_none()
        .cursor_pointer()
        .rounded(4)
        .hover((s) => s.bg(t.hover))
        .tooltip("All keys (?)")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => {
          cx.stop_propagation();
          onKeys?.(cx);
        })
        .child(keycap(t, "?")),
    );
}
