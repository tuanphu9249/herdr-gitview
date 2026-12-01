// The panel's show/hide edges (placement.js cycleEdge, PanelCycle): what
// the list closes and opens when the person hides and shows it.
import { world, reset } from "./stub.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
const { cycleEdge, listPlacement } = await import("../mods/gitview/placement.js");

const A = { id: "spA", active: true, tabs: [{ id: "t1" }, { id: "t2" }] };
const B = { id: "spB", active: false, tabs: [{ id: "t3" }] };
// A layout whose changes slot shows gitview, open or hidden.
const panel = (hidden) => ({ id: "root", children: [{ id: "panel", hidden, children: [{ id: "changes", content: { mod: "gitview" } }] }] });
const at = (shown, space = A) => ({ shown, space: space?.id ?? null, tabs: space?.tabs.map((t) => t.id) ?? [] });

test("the first look at a shown panel is a show (the list opens its file)", () => {
  assert.equal(cycleEdge({ shown: null, space: null }, at(true)).edge, "shown");
});

test("a hide in the same space closes that space's tabs' unit, not another's", () => {
  const { edge } = cycleEdge({ shown: true, space: "spA" }, at(false));
  assert.deepEqual([...edge.hidden], ["t1", "t2"]);
  assert.equal(edge.space, "spA");
});

test("going to a space whose panel is closed closes nothing (coming back finds the diff as it was)", () => {
  assert.equal(cycleEdge({ shown: true, space: "spA" }, at(false, B)).edge, null);
});

test("no change, no edge: a look every 300 ms doesn't reopen or close anything", () => {
  assert.equal(cycleEdge({ shown: true, space: "spA" }, at(true)).edge, null);
  assert.equal(cycleEdge({ shown: false, space: "spA" }, at(false)).edge, null);
});

// Round 9: the launcher closed the panes itself and the list's look came
// only after the panel was shown again: no edge, no file.
test("a cmd-shift-g hide the look missed: its unit closes, and the next look is a show", () => {
  reset({ spaces: [A, B], layout: panel(false) });
  const cycle = listPlacement().cycle();
  assert.equal(cycle.look(), "shown");
  const hidden = cycle.hiddenBy("spA"); // the panel shown again before any look
  assert.deepEqual([...hidden.hidden], ["t1", "t2"]);
  assert.equal(cycle.look(), "shown");
});

test("cmd-shift-g's hide closes the space it hid, even after a quick switch to another", () => {
  reset({ spaces: [{ ...A, active: false }, { ...B, active: true }], layout: panel(false) });
  const cycle = listPlacement().cycle();
  cycle.look();
  assert.equal(cycle.hiddenBy("spA").space, "spA");
});

test("a hide the look saw first isn't closed a second time by cmd-shift-g's message", () => {
  reset({ spaces: [A], layout: panel(false) });
  const cycle = listPlacement().cycle();
  cycle.look();
  world.layout = panel(true);
  assert.ok(cycle.look()?.hidden);
  assert.equal(cycle.hiddenBy("spA"), null);
});

// ---- a review's tab built in the background and shown at once ----

// A cx whose sleeps let time pass for the app: `landed()` runs on the first one (the layout change lands a few frames after the command).
const appCx = (landed) => {
  const cx = { spawn: (f) => f(cx), sleep: async () => { landed?.(); landed = null; } };
  return cx;
};
const settle = () => new Promise((r) => setTimeout(r, 5));

test("reveal: the panel hides first, the tab is selected once the hide has landed, and the tab leaving gives the panel back", async () => {
  reset({ spaces: [A], layout: panel(false), focused: { space: "spA", tab: "t1", pane: "p1" }, panes: [{ pane: "p1", tab: "t1", terminal: "t9" }] });
  const cycle = listPlacement().cycle();
  cycle.look();
  cycle.reveal("tbNEW", appCx(() => { world.layout = panel(true); }));
  assert.deepEqual(world.runs, [["layout.hide", { id: "changes" }]], "the tab is not selected before the hide has landed");
  await settle();
  assert.deepEqual(world.runs, [["layout.hide", { id: "changes" }], ["tab.select", { id: "tbNEW" }]]);
  // The tab shows: nothing more to do (the panel is hidden), and the hide is not a person's (no edge).
  world.focused = { space: "spA", tab: "tbNEW", pane: "pg" };
  world.panes = [{ pane: "pg", tab: "tbNEW", mod: "gitview" }];
  assert.equal(cycle.look(), null);
  assert.equal(cycle.asideStale(), false);
  // Back to another tab: the panel comes back.
  world.focused = { space: "spA", tab: "t1", pane: "p1" };
  world.panes = [{ pane: "p1", tab: "t1", terminal: "t9" }];
  assert.equal(cycle.asideStale(), true);
  cycle.stepAside();
  assert.equal(world.runs.at(-1)[0], "layout.show");
});

test("a look while the hide the copy asked for has not landed is no show, and the landing is no hide of the person's", async () => {
  reset({ spaces: [A], layout: panel(false), focused: { space: "spA", tab: "t1", pane: "p1" }, panes: [{ pane: "p1", tab: "t1", terminal: "t9" }] });
  const cycle = listPlacement().cycle();
  cycle.look();
  cycle.reveal("tbNEW", appCx(() => { world.layout = panel(true); }));
  assert.equal(cycle.look(), null, "still shown, the hide is on its way: not a show");
  await settle();
  assert.equal(cycle.look(), null, "hidden now: not the person's hide, nothing closes");
  assert.equal(cycle.look(), null);
});

test("reveal with no panel on screen only selects the tab", () => {
  reset({ spaces: [A], layout: panel(true) });
  const cycle = listPlacement().cycle();
  cycle.reveal("tbNEW", appCx());
  assert.deepEqual(world.runs, [["tab.select", { id: "tbNEW" }]]);
});

test("a tab with a gitview list pane is the list's own tab from the moment it shows, before it has a record", async () => {
  const { isOwnTab } = await import("../mods/gitview/shared.js");
  reset({ panes: [{ pane: "pg", tab: "tbNEW", mod: "gitview" }, { pane: "pd", tab: "t2", mod: "gitview-diff" }] });
  assert.equal(isOwnTab("tbNEW"), true);
  assert.equal(isOwnTab("t2"), false); // a diff pane the panel opened is not a list of its own
});
