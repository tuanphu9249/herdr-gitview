// The list's review bar (this fork): above the files, "Review for <session> ·
// <title>", the note count, Submit and Dismiss; Submit opens a small form
// under it (Approve or Request changes, a summary, Send). Rows in, elements
// out; the list keeps the state (main.js: `reviewForm`, `summaryInput`) and
// does what a press means.

import { div } from "gpui-kit";
import { h_flex, v_flex, Textarea } from "gpui-base";
import { pill } from "./chrome.js";

// A load that lasts less than this shows no text: nothing flashes for a moment.
export const LOADING_MS = 300;

// A text button; `primary`: the filled one.
function button(t, id, text, { primary = false, busy = false, onPress }) {
  return div()
    .id(id)
    .h(24)
    .px(10)
    .flex_none()
    .flex()
    .items_center()
    .rounded(6)
    .text_size(12)
    .when(!busy, (e) => e.cursor_pointer())
    .when(primary, (e) => e.bg(busy ? t.raised : t.solid).text_color(busy ? t.dim : t.solid_foreground))
    .when(!primary, (e) => e.border_1().border_color(t.border).text_color(t.foreground).hover((s) => s.bg(t.raised)))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => {
      cx.stop_propagation();
      if (!busy) onPress(cx);
    })
    .child(text);
}

// The two verdicts, one raised.
function verdicts(t, form, onPick) {
  const one = (id, text) =>
    div()
      .id(`gitview-verdict-${id}`)
      .px(8)
      .h(22)
      .flex()
      .items_center()
      .rounded(5)
      .text_size(11.5)
      .cursor_pointer()
      .when(form.verdict === id, (e) => e.bg(t.raised).text_color(t.foreground).font_semibold())
      .when(form.verdict !== id, (e) => e.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => onPick(id, cx))
      .child(text);
  return h_flex().flex_none().p(1).gap(1).rounded(6).border_1().border_color(t.border).children([one("approve", "Approve"), one("changes", "Request changes")]);
}

// The bar: `v` is the list. `rec` is the review's record (reviewstore.js).
// While the review is not on (held elsewhere, closed, no command) the bar is
// one line that says so.
export function reviewBar(t, v, rec) {
  const base = h_flex().flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border).text_size(11.5);
  if (rec.phase !== "ready" && rec.phase !== "loading") {
    return base.h(30).child(div().flex_1().min_w(0).truncate().text_color(t.blocked).child(rec.message || "This review is not available here."));
  }
  const who = rec.session ? `Review for ${rec.session}` : "Review";
  const title = rec.title ? ` · ${rec.title}` : "";
  const count = (rec.comments ?? []).length;
  const bar = base
    .h(36)
    .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(rec.phase !== "loading" ? `${who}${title}` : Date.now() - (rec.opened ?? 0) >= LOADING_MS ? "Loading the review…" : ""))
    .when(count > 0, (e) => e.child(pill(t, `${count} note${count === 1 ? "" : "s"}`, { accent: true, id: "gitview-review-notes", onPress: (cx) => v.openReviewNotes(cx) })))
    .child(button(t, "gitview-review-submit", "Submit", { primary: true, busy: rec.phase !== "ready", onPress: (cx) => { v.focusHere(cx); v.reviewSubmit(cx); cx.notify(); } }))
    .child(button(t, "gitview-review-dismiss", "Dismiss", { onPress: (cx) => { v.focusHere(cx); v.reviewDismiss(cx); cx.notify(); } }));
  const rows = [bar];
  if (rec.saveError) rows.push(base.h(22).child(div().flex_1().min_w(0).truncate().text_color(t.ansi1).child(rec.saveError)));
  return v_flex().flex_none().children(rows);
}

// The Submit form, under the bar: `form` {verdict, sending}; `input` the
// summary's TextareaState.
export function reviewForm(t, v, form, input, typing) {
  return v_flex()
    .id("gitview-review-form")
    .flex_none()
    .px(14)
    .py(8)
    .gap(8)
    .border_b(1)
    .border_color(t.border)
    .text_size(12)
    .child(verdicts(t, form, (id, cx) => { v.focusHere(cx); form.verdict = id; cx.notify(); }))
    .child(
      div()
        .id("gitview-review-summary")
        .px(10)
        .py(6)
        .rounded(8)
        .border_1()
        .border_color(typing ? t.accent : t.border)
        .cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(Textarea.new(input).w_full().text_size(12).text_color(t.foreground)),
    )
    .child(
      h_flex()
        .gap(8)
        .items_center()
        .child(button(t, "gitview-review-send", form.sending ? "Sending…" : form.verdict === "approve" ? "Send approval" : "Send changes requested", { primary: true, busy: Boolean(form.sending), onPress: (cx) => { v.focusHere(cx); v.reviewSend(cx); cx.notify(); } }))
        .child(button(t, "gitview-review-cancel", "Cancel", { onPress: (cx) => { v.focusHere(cx); v.closeReviewForm(cx); cx.notify(); } })),
    );
}
