// The bar under the diff pane's header while a search is open: the one-line
// field (its InputState is the pane's), where the current match is
// ("3 of 17"), and a button that clears it. Rows in, elements out; the pane
// keeps the state (main.js) and passes the handlers.

import { div } from "gpui-kit";
import { h_flex, Input } from "gpui-base";
import { icon, iconButton } from "./chrome.js";

export const SEARCH_BAR = 30;

// h: {input (InputState), text (the count line, search.js countLine), typing
// (the field has the keys), onClear(cx)}
export function searchBar(t, h) {
  return h_flex()
    .h(SEARCH_BAR)
    .flex_none()
    .pl(14)
    .pr(8)
    .gap(8)
    .items_center()
    .border_b(1)
    .border_color(t.border)
    .text_size(11)
    .child(icon("search", 12, t.dim))
    .child(
      h_flex()
        .id("gitview-search-field")
        .flex_1()
        .min_w(0)
        .max_w(320)
        .h(22)
        .px(6)
        .items_center()
        .rounded(6)
        .border_1()
        .border_color(h.typing ? t.accent : t.border)
        .text_size(12)
        .text_color(t.foreground)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(Input.new(h.input).flex_1().min_w(0).h(20).flex().items_center().text_size(12).text_color(t.foreground)),
    )
    .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(h.text))
    .child(iconButton(t, "gitview-search-clear", "x", "Clear the search (esc)", h.onClear));
}
