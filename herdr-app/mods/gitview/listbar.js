// The bar under the list's header (the files view): how many files are
// viewed, the switch that hides them, and the filter (a button, or its field
// once `/` opened it). Rows in, elements out; the list keeps the state
// (main.js: lens, filterOpen) and passes the handlers.

import { div } from "gpui-kit";
import { h_flex, Input } from "gpui-base";
import { iconButton } from "./chrome.js";

// h: {done, total (viewed.js progress), hiding, query, open (the field shows),
// input (its InputState), narrow, onHide(cx), onOpen(cx), onClear(cx)}
export function listBar(t, h) {
  const all = h.total > 0 && h.done === h.total;
  return h_flex()
    .h(30)
    .flex_none()
    .pl(14)
    .pr(8)
    .gap(6)
    .items_center()
    .border_b(1)
    .border_color(t.border)
    .text_size(11)
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .text_color(all ? t.accent : t.dim)
        .child(h.total ? `${h.done} of ${h.total} viewed` : h.query ? "No file matches" : ""),
    )
    .when(h.open, (e) =>
      e.child(
        h_flex()
          .id("gitview-filter-field")
          .flex_none()
          .w(h.narrow ? 120 : 170)
          .h(22)
          .px(6)
          .items_center()
          .rounded(6)
          .border_1()
          .border_color(t.accent)
          .text_size(12)
          .text_color(t.foreground)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Input.new(h.input).flex_1().min_w(0).h(20).flex().items_center().text_size(12).text_color(t.foreground)),
      ),
    )
    .when(h.open || Boolean(h.query), (e) => e.child(iconButton(t, "gitview-filter-clear", "x", "Clear the filter (esc)", h.onClear)))
    .when(!h.open, (e) => e.child(iconButton(t, "gitview-filter-open", "search", "Filter the files (/)", h.onOpen)))
    .child(iconButton(t, "gitview-hide-viewed", h.hiding ? "eye-off" : "eye", h.hiding ? "Viewed files are hidden: show them (E)" : "Hide the viewed files (E)", h.onHide, { active: h.hiding }));
}
