// A diff review in gitview (this fork). `local-review open` makes a tab for a
// review item (`tab.new {mod: "gitview-review", props: {id, returnTab}}`); this
// launcher is that tab's only pane. It reads the item through `local-review
// json get`, then turns the tab into gitview's own layout: the diff pane on the
// left and the list on the right, in review mode (props `review` on both;
// placement.js, reviewmode.js). It draws one line while it works, and the
// reason when it can't (no command, not a diff review, closed).
// Read props() only in init (a tab mod's props come from there, not from the
// argument).

import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { checking, exec, focused, home, panes, props, settings, spaces, theme, writeTextFile } from "herdr";
import { run } from "./telemetry.js";
import { gv, message } from "./engine.js";
import { createReviewClient } from "./reviewclient.js";
import { launchProps } from "./reviewmode.js";
import { newReview, reviewIn, setReview } from "./reviewstore.js";
import { layoutProps, ownPane, refusal } from "./launch.js";

const LIST_PERCENT = 29;
const LINE_AFTER_MS = 300;

// Waits until `test()` holds (`tries` looks, `ms` apart).
async function until(cx, test, tries, ms) {
  for (let i = 0; i < tries && !test(); i++) await cx.sleep(ms);
  return Boolean(test());
}

export default class GitviewReview extends View {
  init(given, cx) {
    const p = launchProps(props?.() ?? given);
    this.line = p ? "Opening the review…" : "This tab was opened without a review. Start one with /review.";
    this.failed = !p;
    // The line shows after a moment, not at once: it would flash.
    this.bornAt = Date.now();
    cx.spawn(async (cx) => { await cx.sleep(LINE_AFTER_MS + 20); cx.notify(); });
    if (!p || checking()) return; // `herdr-app check` runs init for real: start no process
    cx.spawn(async (cx) => {
      try {
        await this.open(p, cx);
      } catch (e) {
        this.line = message(e);
        this.failed = true;
      }
      cx.notify();
    });
  }

  async open(p, cx) {
    // The tab may show up in panes() a moment after this copy starts.
    let own = null;
    await until(cx, () => (own = ownPane({ panes: panes(), focusedTab: focused()?.tab ?? null })), 20, 250);
    if (!own) throw new Error("the review tab was not found");
    const client = createReviewClient({ exec, write: (path, text) => writeTextFile(path, text, null), home: home() });
    const reply = await client.get(p.id);
    const why = refusal(reply, p.id);
    if (why) {
      this.line = why;
      this.failed = true;
      return;
    }
    const space = spaces().find((s) => s.tabs.some((t) => t.id === own.tab))?.id ?? null;
    const plan = reply.item.plan;
    // The tab is a review's from now on: the Changes panel keeps out of it.
    if (reviewIn(own.tab)?.id !== p.id) setReview(own.tab, newReview({ id: p.id, returnTab: p.returnTab, plan }));
    const at = layoutProps({ id: p.id, returnTab: p.returnTab, plan, space, tab: own.tab });
    // The diff pane takes this pane's place, then the list at the right edge;
    // this pane closes last (split new off old, then close the old).
    const inTab = (mod) => panes().some((x) => x.tab === own.tab && x.mod === mod);
    run("pane.split", { pane: own.pane, direction: "right", mod: "gitview-diff", props: at.diff });
    if (!(await until(cx, () => inTab("gitview-diff"), 40, 50))) throw new Error("the diff pane didn't open");
    // Right after it shows up, the window may not have the tab's panes yet.
    for (let i = 0; ; i++) {
      try {
        await gv(["sidebar", "--tab", own.tab, "--mod", "gitview", "--percent", String(LIST_PERCENT), "--props", JSON.stringify(at.list)]);
        break;
      } catch (e) {
        if (i >= 10 || !/no pane/.test(message(e))) throw e;
        await cx.sleep(500);
      }
    }
    if (!(await until(cx, () => inTab("gitview"), 40, 50))) throw new Error("the file list didn't open");
    run("pane.close", { pane: own.pane });
  }

  render() {
    const t = theme();
    return v_flex()
      .size_full()
      .items_center()
      .justify_center()
      .bg(t.background)
      .text_size(13)
      .text_color(this.failed ? t.blocked : t.muted)
      .font_family(settings().ui_font ?? "Geist")
      .child(div().px(24).child(this.failed || Date.now() - this.bornAt >= LINE_AFTER_MS ? this.line : ""));
  }
}
